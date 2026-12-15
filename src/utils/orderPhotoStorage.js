export const getOrderPhotoUploadOptions = (orderId, photoIndex) => ({
    folder: `ghtk/orders/${orderId}`,
    public_id: `package-photo-${photoIndex + 1}`,
    overwrite: false,
    resource_type: 'image'
});

export const getDeliveryProofUploadOptions = (orderId) => ({
    folder: `ghtk/delivery-proof/${orderId}`,
    public_id: 'proof-photo',
    overwrite: false,
    resource_type: 'image'
});

export const getDeliveryFailureUploadOptions = (orderId, failureId) => ({
    folder: `ghtk/delivery-failure/${orderId}`,
    public_id: `failure-${failureId}`,
    overwrite: false,
    resource_type: 'image'
});
