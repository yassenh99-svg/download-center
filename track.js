// --- Global Variables ---
let map;
let userMarker = null;
let passengerRoutePolyline = null;
let driverPathPolyline = null;   
let shareData = null;
let countdownInterval;

const shareId = window.location.pathname.split('/').pop();
const errorOverlay = document.getElementById('error-overlay');
const errorMessageElement = document.getElementById('error-message');
const stopSharingButton = document.getElementById('stop-sharing');

// --- Helper Functions ---

function showError(message) {
    console.error("Tracking Error:", message);
    if (errorMessageElement) errorMessageElement.textContent = message;
    if (errorOverlay) errorOverlay.style.display = 'flex';
}

function createTrackingMarkerIcon(imageUrl) {
    const defaultAvatarUrl = 'https://cdn-icons-png.flaticon.com/512/149/149071.png'; 
    return L.divIcon({
        html: `
            <div class="custom-tracking-marker">
                <div class="profile-image-circle">
                    <img src="${imageUrl || defaultAvatarUrl}" alt="user" onerror="this.src='${defaultAvatarUrl}'">
                </div>
                <div class="location-dot"></div>
            </div>
        `,
        className: '',
        iconSize: [50, 65],
        iconAnchor: [25, 65]
    });
}

// --- Initialization ---
async function initializeTracking() {
    console.log("Initializing tracking for shareId:", shareId);
    try {
        const response = await fetch(`/api/track/${shareId}`);
        if (!response.ok) throw new Error(`Failed to load data (${response.status})`);
        
        shareData = await response.json();
        console.log('Initial Data Received:', shareData);

        if (shareData.expiresAt) {
            startCountdown(shareData.expiresAt);
        }

        if (!shareData || !shareData.ride || !shareData.user) {
            throw new Error('Incomplete data received from server.');
        }

        const ride = shareData.ride;
        const user = shareData.user;
        const rideId = shareData.rideId;

        // --- Initialize Map ---
        // نبدأ الخريطة في المنتصف الافتراضي، وسيتم تحريكها فور وصول السوكيت
        const initialCenter = ride.originLat ? [ride.originLat, ride.originLng] : [30.0444, 31.2357];
        map = L.map('map').setView(initialCenter, 13);

        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '© OpenStreetMap contributors'
        }).addTo(map);

        // --- Draw Planned Route (Orange/Blue) ---
        let routePoints = [];
        if (ride.polyline) {
            try {
                routePoints = polyline.decode(ride.polyline).map(p => [p[0], p[1]]);
                passengerRoutePolyline = L.polyline(routePoints, { color: '#3388ff', weight: 5, opacity: 0.7 }).addTo(map);
                // نقوم بعمل Zoom ليرى المستخدم كامل المسار مبدئياً
                map.fitBounds(passengerRoutePolyline.getBounds(), { padding: [50, 50] });
            } catch(e) {
                console.error("Polyline decode error:", e);
            }
        }

        // --- Create Driver Path Line (Actual Path) ---
        driverPathPolyline = L.polyline([], {
            color: '#e60000', // أحمر للمسار الفعلي
            weight: 4,
            opacity: 0.9
        }).addTo(map);

        // --- Create Driver Marker ---
        // نضعه مبدئياً في نقطة البداية
        const startPos = routePoints.length > 0 ? routePoints[0] : initialCenter;
        userMarker = L.marker(startPos, { icon: createTrackingMarkerIcon(user.profileImage) }).addTo(map)
            .bindPopup(`<b>${user.name}</b>`);

        // --- Connect Socket ---
        connectSocketIO(rideId);

        // --- UI Handlers ---
        if (stopSharingButton) {
            stopSharingButton.addEventListener('click', () => {
                 alert("Sharing stopped (simulation).");
            });
        }

    } catch (error) {
        showError(error.message);
    }
}

// --- Socket.IO Connection ---
let socket = null;

function connectSocketIO(rideId) {
    console.log("Connecting to Socket.IO...");
    socket = io(); 

    socket.on('connect', () => {
        console.log('Socket connected:', socket.id);
        socket.emit('join_tracking_room', shareId);
    });

    socket.on('tracking_joined', (data) => {
        console.log(`Joined room: ${data.rideId}`);
    });

    // --- استقبال الموقع الأولي ---
    socket.on('existing_locations', (locations) => {
         console.log('📍 Received existing_locations:', locations);
         
         if (!shareData || !shareData.user) {
             console.error("Wait! shareData.user is missing.");
             return;
         }

         const targetDriverId = shareData.user.id;
         console.log(`🆔 Target Driver ID (Page): ${targetDriverId}`);

         // طباعة الـ IDs القادمة للمقارنة
         if(locations.length > 0) {
            console.log(`📦 Incoming ID (Server): ${locations[0].userId}`);
         }

         // 1. المحاولة الأولى: البحث عن ID مطابق تماماً
         let driverLoc = locations.find(loc => loc.userId === targetDriverId);

         // 2. المحاولة الثانية (Fallback): إذا لم نجد تطابقاً، وكان هناك موقع واحد فقط، نعتبره هو السائق
         // هذا يحل المشكلة إذا كان هناك اختلاف بسيط في الـ ID
         if (!driverLoc && locations.length > 0) {
             console.warn("⚠️ ID mismatch detected, but assuming the single available location is the driver.");
             driverLoc = locations[0];
         }

         if (driverLoc) {
            console.log("✅ Moving marker to:", driverLoc.lat, driverLoc.lng);
            const newLatLng = L.latLng(driverLoc.lat, driverLoc.lng);
            
            if (userMarker) userMarker.setLatLng(newLatLng);
            if (driverPathPolyline) driverPathPolyline.addLatLng(newLatLng);
            
            // تحريك الكاميرا
            map.setView(newLatLng, 16, { animate: true }); 
            
         } else {
            console.warn("❌ No suitable driver location found.");
         }
    });

    // --- استقبال التحديثات الحية ---
    socket.on('location-update', (data) => {
        console.log('📡 Live Update:', data);
        
        // السماح بالتحديث إذا تطابق الـ ID أو لم يكن لدينا ID للتحقق منه بعد
        if (shareData && (data.userId === shareData.user.id)) {
            const newLatLng = L.latLng(data.lat, data.lng);
            console.log("📍 Live moving to:", newLatLng);

            if (userMarker) userMarker.setLatLng(newLatLng); 
            if (driverPathPolyline) driverPathPolyline.addLatLng(newLatLng);
            map.panTo(newLatLng); 
        }
    });

    socket.on('tracking_error', (msg) => showError(msg));
}

function startCountdown(expiryDateString) {
    const expiryTime = new Date(expiryDateString).getTime();
    const timerElement = document.getElementById('countdown-timer');
    
    if (!timerElement) return;

    // تحديث فوري
    updateTimer();

    // تحديث كل ثانية
    countdownInterval = setInterval(updateTimer, 1000);

    function updateTimer() {
        const now = new Date().getTime();
        const distance = expiryTime - now;

        if (distance < 0) {
            clearInterval(countdownInterval);
            timerElement.innerHTML = "EXPIRED";
            timerElement.style.color = "red";
            showError("Link has expired.");
            // يمكن إيقاف الاتصال هنا أيضاً
            if (socket) socket.disconnect();
            return;
        }

        // حساب الساعات والدقائق والثواني
        const hours = Math.floor((distance % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
        const minutes = Math.floor((distance % (1000 * 60 * 60)) / (1000 * 60));
        const seconds = Math.floor((distance % (1000 * 60)) / 1000);

        // تنسيق العرض (00:00:00)
        timerElement.innerHTML = 
            (hours < 10 ? "0" + hours : hours) + ":" + 
            (minutes < 10 ? "0" + minutes : minutes) + ":" + 
            (seconds < 10 ? "0" + seconds : seconds);
    }
}

document.addEventListener('DOMContentLoaded', initializeTracking);