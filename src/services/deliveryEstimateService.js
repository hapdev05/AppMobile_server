import { geocodeShipperAddress, getShipperDirections } from './shipperMapService.js';
import { getSavedRecipientCoordinates } from '../utils/recipientLocation.js';

export const isLocationFresh = (updatedAt, now = Date.now()) => {
    const timestamp = typeof updatedAt === 'number' ? updatedAt : Date.parse(updatedAt);
    return Number.isFinite(timestamp) &&
        timestamp <= now &&
        now - timestamp <= 15 * 60 * 1000;
};

export const buildRouteOptions = (routes, now = Date.now()) => {
    const options = routes
        .map((route, index) => {
            const distanceMeters = Number(route?.distanceMeters);
            const durationSeconds = Number(route?.durationSeconds);
            const polylines = Array.isArray(route?.polylines)
                ? route.polylines.filter((polyline) => typeof polyline === 'string' && polyline.length > 0)
                : [];

            if (!Number.isFinite(distanceMeters) || distanceMeters <= 0 ||
                !Number.isFinite(durationSeconds) || durationSeconds <= 0 ||
                polylines.length === 0) {
                return null;
            }

            return {
                id: route.id || index + 1,
                distanceMeters,
                durationSeconds,
                polylines,
                estimatedArrival: new Date(now + durationSeconds * 1000).toISOString()
            };
        })
        .filter(Boolean)
        .sort((left, right) => left.durationSeconds - right.durationSeconds);

    return options.map((option, index) => ({
        ...option,
        recommended: index === 0
    }));
};

export const resolveRecipientCoordinates = async (recipient) => {
    const savedCoordinates = getSavedRecipientCoordinates(recipient);
    if (savedCoordinates) return savedCoordinates;

    if (typeof recipient?.address !== 'string' || !recipient.address.trim()) {
        const error = new Error('Recipient address could not be located');
        error.code = 'DESTINATION_NOT_FOUND';
        throw error;
    }

    const geocoded = await geocodeShipperAddress(recipient.address);
    return {
        latitude: geocoded.lat,
        longitude: geocoded.long
    };
};

const parseCoordinate = (value) => {
    if ((typeof value !== 'number' && typeof value !== 'string') ||
        (typeof value === 'string' && !value.trim())) {
        return null;
    }

    const coordinate = Number(value);
    return Number.isFinite(coordinate) ? coordinate : null;
};

export const getDeliveryEstimate = async ({ order, now = Date.now() }) => {
    const latitude = parseCoordinate(order.shipperLocation?.latitude);
    const longitude = parseCoordinate(order.shipperLocation?.longitude);
    if (latitude === null || longitude === null ||
        latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
        const error = new Error('Shipper location is not available');
        error.code = 'SHIPPER_LOCATION_MISSING';
        throw error;
    }

    let destination;
    try {
        destination = await resolveRecipientCoordinates(order.recipient);
    } catch (error) {
        if (error.code === 'LOCATION_NOT_FOUND') {
            const destinationError = new Error('Recipient address could not be located');
            destinationError.code = 'DESTINATION_NOT_FOUND';
            throw destinationError;
        }
        throw error;
    }

    const { routes } = await getShipperDirections(
        latitude,
        longitude,
        destination.latitude,
        destination.longitude
    );
    const options = buildRouteOptions(routes, now);
    if (options.length === 0) {
        const error = new Error('No route options were returned');
        error.code = 'ROUTE_NOT_FOUND';
        throw error;
    }

    return {
        generatedAt: new Date(now).toISOString(),
        shipperLocationUpdatedAt: order.shipperLocation.updatedAt,
        routes: options
    };
};
