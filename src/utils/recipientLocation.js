const toCoordinate = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const coordinate = Number(value);
    return Number.isFinite(coordinate) ? coordinate : null;
};

export const getSavedRecipientCoordinates = (recipient) => {
    if (!recipient || typeof recipient !== 'object') return null;

    const candidates = [
        { latitude: recipient.latitude, longitude: recipient.longitude },
        { latitude: recipient.lat, longitude: recipient.long },
        recipient.location,
        recipient.coordinates
    ];

    for (const candidate of candidates) {
        const latitude = toCoordinate(candidate?.latitude ?? candidate?.lat);
        const longitude = toCoordinate(candidate?.longitude ?? candidate?.long);
        if (latitude !== null && longitude !== null &&
            latitude >= -90 && latitude <= 90 &&
            longitude >= -180 && longitude <= 180) {
            return { latitude, longitude };
        }
    }

    return null;
};
