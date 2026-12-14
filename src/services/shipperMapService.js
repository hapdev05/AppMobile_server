const NOMINATIM_URL = 'https://nominatim.openstreetmap.org';
const OSRM_URLS = [
    'https://router.project-osrm.org',
    'https://routing.openstreetmap.de/routed-car'
];
const POLYLINE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const NOMINATIM_INTERVAL_MS = 1000;
const MAX_GEOCODE_CACHE_ENTRIES = 500;

const geocodeCache = new Map();
let nominatimQueue = Promise.resolve();
let nextNominatimRequestAt = 0;

const createMapError = (statusCode, code, message) =>
    Object.assign(new Error(message), { statusCode, code });

const parseFiniteNumber = (value) => {
    if ((typeof value !== 'number' && typeof value !== 'string') ||
        (typeof value === 'string' && !value.trim())) {
        return null;
    }

    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

export const parseMapCoordinates = (latitudeValue, longitudeValue) => {
    const latitude = parseFiniteNumber(latitudeValue);
    const longitude = parseFiniteNumber(longitudeValue);
    if (latitude === null || longitude === null ||
        latitude < -90 || latitude > 90 ||
        longitude < -180 || longitude > 180) {
        throw createMapError(400, 'INVALID_COORDINATES', 'Tọa độ không hợp lệ');
    }

    return { latitude, longitude };
};

export const getDistanceMeters = (first, second) => {
    const toRadians = (degrees) => degrees * Math.PI / 180;
    const latitudeDelta = toRadians(second.latitude - first.latitude);
    const longitudeDelta = toRadians(second.longitude - first.longitude);
    const firstLatitude = toRadians(first.latitude);
    const secondLatitude = toRadians(second.latitude);
    const haversine = Math.sin(latitudeDelta / 2) ** 2 +
        Math.cos(firstLatitude) * Math.cos(secondLatitude) *
        Math.sin(longitudeDelta / 2) ** 2;

    return 2 * 6_371_000 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
};

const encodeUnsignedValue = (value) => {
    let remaining = value;
    let encoded = '';

    while (remaining > 0x1f) {
        encoded += POLYLINE_ALPHABET[(remaining & 0x1f) | 0x20];
        remaining = Math.floor(remaining / 32);
    }

    return encoded + POLYLINE_ALPHABET[remaining];
};

const encodeSignedValue = (value) =>
    encodeUnsignedValue(value < 0 ? (-value * 2) - 1 : value * 2);

export const encodeFlexiblePolyline = (coordinates) => {
    if (!Array.isArray(coordinates) || coordinates.length < 2) {
        throw new Error('Tuyến đường trả về không đủ điểm để hiển thị');
    }

    let encoded = encodeUnsignedValue(1) + encodeUnsignedValue(5);
    let previousLatitude = 0;
    let previousLongitude = 0;

    coordinates.forEach((coordinate) => {
        const longitude = Array.isArray(coordinate) ? parseFiniteNumber(coordinate[0]) : null;
        const latitude = Array.isArray(coordinate) ? parseFiniteNumber(coordinate[1]) : null;
        if (latitude === null || longitude === null ||
            latitude < -90 || latitude > 90 ||
            longitude < -180 || longitude > 180) {
            throw new Error('Tọa độ tuyến đường nằm ngoài phạm vi hợp lệ');
        }

        const scaledLatitude = Math.round(latitude * 100000);
        const scaledLongitude = Math.round(longitude * 100000);
        encoded += encodeSignedValue(scaledLatitude - previousLatitude);
        encoded += encodeSignedValue(scaledLongitude - previousLongitude);
        previousLatitude = scaledLatitude;
        previousLongitude = scaledLongitude;
    });

    return encoded;
};

const getMapUserAgent = () => {
    const contactEmail = process.env.NOMINATIM_CONTACT_EMAIL?.trim();
    return contactEmail
        ? `SFlashDelivery/1.0 (${contactEmail})`
        : 'SFlashDelivery/1.0';
};

const requestJson = async (url, timeoutMs = 15000) => {
    let response;
    try {
        response = await fetch(url, {
            headers: {
                Accept: 'application/json',
                'User-Agent': getMapUserAgent()
            },
            signal: AbortSignal.timeout(timeoutMs)
        });
    } catch {
        throw createMapError(502, 'MAP_PROVIDER_UNAVAILABLE', 'Dịch vụ bản đồ hiện không phản hồi');
    }

    if (!response.ok) {
        if (response.status === 429) {
            throw createMapError(
                429,
                'MAP_PROVIDER_RATE_LIMITED',
                'Dịch vụ bản đồ đang giới hạn yêu cầu. Vui lòng thử lại sau'
            );
        }
        if (response.status >= 500) {
            throw createMapError(502, 'MAP_PROVIDER_UNAVAILABLE', 'Dịch vụ bản đồ hiện không phản hồi');
        }
        throw createMapError(502, 'MAP_PROVIDER_ERROR', 'Không thể truy vấn dịch vụ bản đồ');
    }

    try {
        return await response.json();
    } catch {
        throw createMapError(502, 'MAP_PROVIDER_ERROR', 'Dữ liệu bản đồ trả về không hợp lệ');
    }
};

const cacheGeocodeResult = (key, result) => {
    if (geocodeCache.size >= MAX_GEOCODE_CACHE_ENTRIES) {
        geocodeCache.delete(geocodeCache.keys().next().value);
    }
    geocodeCache.set(key, result);
};

const requestNominatim = async (path, parameters, cacheKey) => {
    if (geocodeCache.has(cacheKey)) {
        return geocodeCache.get(cacheKey);
    }

    const previousRequest = nominatimQueue;
    let releaseRequest;
    nominatimQueue = new Promise((resolve) => {
        releaseRequest = resolve;
    });

    await previousRequest;
    try {
        const waitMs = Math.max(0, nextNominatimRequestAt - Date.now());
        if (waitMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, waitMs));
        }
        nextNominatimRequestAt = Date.now() + NOMINATIM_INTERVAL_MS;

        const url = new URL(`${NOMINATIM_URL}/${path}`);
        Object.entries({
            format: 'jsonv2',
            addressdetails: 1,
            'accept-language': 'vi',
            ...parameters
        }).forEach(([key, value]) => url.searchParams.set(key, String(value)));
        const result = await requestJson(url, 8000);
        cacheGeocodeResult(cacheKey, result);
        return result;
    } finally {
        releaseRequest();
    }
};

const normalizeGeocodeResult = (item) => {
    const latitude = parseFiniteNumber(item?.lat);
    const longitude = parseFiniteNumber(item?.lon);
    if (latitude === null || longitude === null ||
        latitude < -90 || latitude > 90 ||
        longitude < -180 || longitude > 180) {
        throw createMapError(404, 'LOCATION_NOT_FOUND', 'Không tìm thấy tọa độ phù hợp');
    }

    const address = item.address || {};
    return {
        lat: latitude,
        long: longitude,
        address: item.display_name || '',
        city: address.city || address.town || address.village ||
            address.municipality || address.county || '',
        country: address.country || '',
        postalCode: address.postcode || ''
    };
};

export const geocodeShipperAddress = async (address) => {
    if (typeof address !== 'string' || !address.trim() || address.trim().length > 500) {
        throw createMapError(400, 'INVALID_ADDRESS', 'Vui lòng nhập địa chỉ hợp lệ');
    }

    const normalizedAddress = address.trim();
    const cacheKey = `resolved:search:${normalizedAddress.toLocaleLowerCase('vi')}`;
    if (geocodeCache.has(cacheKey)) return geocodeCache.get(cacheKey);

    const matches = await requestNominatim(
        'search',
        { q: normalizedAddress, limit: 1, countrycodes: 'vn' },
        `search:${normalizedAddress.toLocaleLowerCase('vi')}`
    );
    if (!matches[0]) {
        throw createMapError(404, 'LOCATION_NOT_FOUND', 'Không tìm thấy địa chỉ phù hợp');
    }

    const result = normalizeGeocodeResult(matches[0]);
    cacheGeocodeResult(cacheKey, result);
    return result;
};

export const reverseGeocodeShipperLocation = async (latitudeValue, longitudeValue) => {
    const { latitude, longitude } = parseMapCoordinates(latitudeValue, longitudeValue);
    const cacheKey = `resolved:reverse:${latitude.toFixed(5)},${longitude.toFixed(5)}`;
    if (geocodeCache.has(cacheKey)) return geocodeCache.get(cacheKey);

    const match = await requestNominatim(
        'reverse',
        { lat: latitude, lon: longitude, zoom: 18 },
        `reverse:${latitude.toFixed(5)},${longitude.toFixed(5)}`
    );
    if (!match || match.error) {
        throw createMapError(404, 'LOCATION_NOT_FOUND', 'Không tìm thấy địa chỉ cho vị trí này');
    }

    const result = normalizeGeocodeResult(match);
    cacheGeocodeResult(cacheKey, result);
    return result;
};

export const buildShipperRouteOptions = (routes) =>
    (Array.isArray(routes) ? routes : [])
        .map((route, index) => {
            const distanceMeters = Number(route?.distance);
            const durationSeconds = Number(route?.duration);
            const coordinates = route?.geometry?.coordinates;
            const validCoordinates = Array.isArray(coordinates) && coordinates.length >= 2 &&
                coordinates.every((coordinate) => {
                    if (!Array.isArray(coordinate)) return false;
                    const longitude = parseFiniteNumber(coordinate[0]);
                    const latitude = parseFiniteNumber(coordinate[1]);
                    return latitude !== null && longitude !== null &&
                        latitude >= -90 && latitude <= 90 &&
                        longitude >= -180 && longitude <= 180;
                });
            if (!Number.isFinite(distanceMeters) || distanceMeters <= 0 ||
                !Number.isFinite(durationSeconds) || durationSeconds <= 0 ||
                !validCoordinates) {
                return null;
            }

            return {
                id: index + 1,
                distanceMeters,
                durationSeconds,
                polylines: [encodeFlexiblePolyline(coordinates)]
            };
        })
        .filter(Boolean)
        .sort((left, right) => left.durationSeconds - right.durationSeconds)
        .map((route, index) => ({
            ...route,
            recommended: index === 0
        }));

export const getShipperDirections = async (
    originLatitude,
    originLongitude,
    destinationLatitude,
    destinationLongitude
) => {
    const origin = parseMapCoordinates(originLatitude, originLongitude);
    const destination = parseMapCoordinates(destinationLatitude, destinationLongitude);
    let lastError;
    for (const [index, osrmUrl] of OSRM_URLS.entries()) {
        const routeUrl = new URL(
            `${osrmUrl}/route/v1/driving/${origin.longitude},${origin.latitude};${destination.longitude},${destination.latitude}`
        );
        routeUrl.searchParams.set('alternatives', '2');
        routeUrl.searchParams.set('overview', 'full');
        routeUrl.searchParams.set('geometries', 'geojson');
        routeUrl.searchParams.set('steps', 'false');
        routeUrl.searchParams.set('radiuses', '100;100');

        try {
            const result = await requestJson(routeUrl, 4000);
            const routes = buildShipperRouteOptions(result?.routes);
            if (result?.code === 'Ok' && routes.length > 0) {
                return { routes };
            }

            lastError = createMapError(404, 'ROUTE_NOT_FOUND', 'Không tìm thấy tuyến đường phù hợp');
            if (index < OSRM_URLS.length - 1) {
                console.warn('OSRM route provider returned no route; trying fallback:', routeUrl.host);
            }
        } catch (error) {
            lastError = error;
            if (![
                'MAP_PROVIDER_UNAVAILABLE',
                'MAP_PROVIDER_RATE_LIMITED',
                'MAP_PROVIDER_ERROR'
            ].includes(error.code) ||
                index === OSRM_URLS.length - 1) {
                throw error;
            }
            console.warn('OSRM route provider unavailable; trying fallback:', routeUrl.host);
        }
    }

    throw lastError || createMapError(404, 'ROUTE_NOT_FOUND', 'Không tìm thấy tuyến đường phù hợp');
};
