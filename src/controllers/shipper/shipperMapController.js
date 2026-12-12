import {
    geocodeShipperAddress,
    getShipperDirections,
    reverseGeocodeShipperLocation
} from '../../services/shipperMapService.js';

const sendMapError = (res, error) => {
    console.error('Shipper map request failed:', error.code || error.message);
    return res.status(error.statusCode || 502).json({
        error: error.message || 'Không thể xử lý yêu cầu bản đồ',
        code: error.code || 'MAP_REQUEST_FAILED'
    });
};

const geocodeAddress = async (req, res) => {
    try {
        const result = await geocodeShipperAddress(req.query.address);
        return res.status(200).json(result);
    } catch (error) {
        return sendMapError(res, error);
    }
};

const reverseGeocodeLocation = async (req, res) => {
    try {
        const result = await reverseGeocodeShipperLocation(req.query.lat, req.query.long);
        return res.status(200).json(result);
    } catch (error) {
        return sendMapError(res, error);
    }
};

const getDirections = async (req, res) => {
    try {
        const result = await getShipperDirections(
            req.query.originLat,
            req.query.originLong,
            req.query.destinationLat,
            req.query.destinationLong
        );
        return res.status(200).json(result);
    } catch (error) {
        return sendMapError(res, error);
    }
};

export { geocodeAddress, reverseGeocodeLocation, getDirections };
