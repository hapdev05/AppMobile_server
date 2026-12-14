import { getSavedRecipientCoordinates } from './recipientLocation.js';

export const validateCreateOrderInput = ({ orderName, price, recipient, sender }) => {
    const missingFields = [];
    if (typeof orderName !== 'string' || !orderName.trim()) missingFields.push('orderName');
    if (price === undefined || price === null || price === '') missingFields.push('price');
    if (!recipient) missingFields.push('recipient');
    if (!sender) missingFields.push('sender');

    if (missingFields.length > 0) {
        return `Missing required fields: ${missingFields.join(', ')}`;
    }

    const numericPrice = Number(price);
    if (!Number.isFinite(numericPrice) || numericPrice <= 0) {
        return 'Price must be a positive number.';
    }

    const hasContactDetails = (contact) =>
        contact &&
        typeof contact === 'object' &&
        ['name', 'phone', 'address'].every(
            (field) => typeof contact[field] === 'string' && contact[field].trim().length > 0
        );

    if (!hasContactDetails(recipient) || !hasContactDetails(sender)) {
        return 'Missing recipient or sender information';
    }

    const hasRecipientCoordinates = [
        recipient.latitude,
        recipient.longitude,
        recipient.lat,
        recipient.long,
        recipient.location,
        recipient.coordinates
    ].some((value) => value !== undefined && value !== null);
    if (hasRecipientCoordinates && !getSavedRecipientCoordinates(recipient)) {
        return 'Recipient coordinates must include a valid latitude and longitude.';
    }

    return null;
};
