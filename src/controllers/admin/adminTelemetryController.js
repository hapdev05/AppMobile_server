import { getApiTelemetrySnapshot } from '../../services/apiTelemetryService.js';

const getApiTelemetry = (req, res) => {
    return res.status(200).json(getApiTelemetrySnapshot());
};

export { getApiTelemetry };
