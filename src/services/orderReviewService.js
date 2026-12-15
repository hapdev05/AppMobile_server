export const validateOrderReview = ({ rating, comment }) => {
    const numericRating = Number(rating);
    if (!Number.isInteger(numericRating) || numericRating < 1 || numericRating > 5) {
        const error = new Error('Đánh giá phải từ 1 đến 5 sao');
        error.code = 'INVALID_REVIEW_RATING';
        throw error;
    }

    if (comment !== undefined && comment !== null &&
        (typeof comment !== 'string' || comment.trim().length > 1000)) {
        const error = new Error('Nhận xét không được vượt quá 1000 ký tự');
        error.code = 'INVALID_REVIEW_COMMENT';
        throw error;
    }

    return {
        rating: numericRating,
        comment: typeof comment === 'string' ? comment.trim() : ''
    };
};

export const summarizeOrderReviews = (orders) => {
    const reviews = orders
        .filter((order) => order.review && Number.isInteger(Number(order.review.rating)))
        .map((order) => ({
            orderId: String(order.orderId),
            orderName: order.orderName || 'Đơn hàng',
            customerName: order.review.customerName || order.username || 'Khách hàng',
            shipperName: order.shipperName || '',
            rating: Number(order.review.rating),
            comment: typeof order.review.comment === 'string' ? order.review.comment : '',
            createdAt: order.review.createdAt || null
        }))
        .sort((first, second) =>
            Date.parse(second.createdAt || '') - Date.parse(first.createdAt || '')
        );
    const ratingTotal = reviews.reduce((total, review) => total + review.rating, 0);

    return {
        totalReviews: reviews.length,
        averageRating: reviews.length ? Number((ratingTotal / reviews.length).toFixed(2)) : null,
        negativeReviewCount: reviews.filter((review) => review.rating <= 2).length,
        reviews: reviews.slice(0, 100),
        negativeReviews: reviews.filter((review) => review.rating <= 2).slice(0, 100)
    };
};
