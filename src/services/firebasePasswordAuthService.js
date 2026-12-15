const FIREBASE_PASSWORD_AUTH_URL =
    'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword';

export const verifyFirebasePassword = async (
    email,
    password,
    {
        apiKey = process.env.FIREBASE_WEB_API_KEY?.trim(),
        fetchImpl = fetch
    } = {}
) => {
    if (!apiKey) {
        const error = new Error('Firebase password authentication is not configured');
        error.code = 'FIREBASE_AUTH_NOT_CONFIGURED';
        throw error;
    }

    let response;
    try {
        response = await fetchImpl(`${FIREBASE_PASSWORD_AUTH_URL}?key=${encodeURIComponent(apiKey)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email,
                password,
                returnSecureToken: true
            }),
            signal: AbortSignal.timeout(10000)
        });
    } catch (cause) {
        const error = new Error('Firebase Authentication could not be reached');
        error.code = 'FIREBASE_AUTH_UNAVAILABLE';
        error.cause = cause;
        throw error;
    }

    let result;
    try {
        result = await response.json();
    } catch (cause) {
        const error = new Error('Firebase Authentication returned an invalid response');
        error.code = 'FIREBASE_AUTH_INVALID_RESPONSE';
        error.cause = cause;
        throw error;
    }

    if (!response.ok) {
        const providerCode = result?.error?.message;
        if (
            response.status === 400 &&
            ['EMAIL_NOT_FOUND', 'INVALID_PASSWORD', 'INVALID_LOGIN_CREDENTIALS', 'USER_DISABLED']
                .includes(providerCode)
        ) {
            const error = new Error('Invalid username or password');
            error.code = 'INVALID_CREDENTIALS';
            throw error;
        }

        const error = new Error('Firebase Authentication rejected the sign-in request');
        error.code = 'FIREBASE_AUTH_PROVIDER_ERROR';
        error.httpStatus = response.status;
        throw error;
    }

    if (typeof result?.localId !== 'string' || typeof result?.email !== 'string') {
        const error = new Error('Firebase Authentication returned incomplete user data');
        error.code = 'FIREBASE_AUTH_INVALID_RESPONSE';
        throw error;
    }

    return {
        firebaseUid: result.localId,
        email: result.email
    };
};
