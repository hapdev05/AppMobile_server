import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyFirebasePassword } from '../src/services/firebasePasswordAuthService.js';

test('Firebase password authentication sends credentials to Identity Toolkit and returns only user identity', async () => {
    let requestUrl = '';
    let requestBody;
    const result = await verifyFirebasePassword('user@example.com', 'test-password', {
        apiKey: 'test-web-api-key',
        fetchImpl: async (url, options) => {
            requestUrl = url;
            requestBody = JSON.parse(options.body);
            return {
                ok: true,
                json: async () => ({
                    localId: 'firebase-user-id',
                    email: 'user@example.com',
                    idToken: 'must-not-be-returned'
                })
            };
        }
    });

    assert.match(requestUrl, /accounts:signInWithPassword\?key=test-web-api-key$/);
    assert.deepEqual(requestBody, {
        email: 'user@example.com',
        password: 'test-password',
        returnSecureToken: true
    });
    assert.deepEqual(result, {
        firebaseUid: 'firebase-user-id',
        email: 'user@example.com'
    });
});

test('Firebase password authentication rejects missing configuration without making a request', async () => {
    let called = false;
    await assert.rejects(
        verifyFirebasePassword('user@example.com', 'test-password', {
            apiKey: '',
            fetchImpl: async () => {
                called = true;
            }
        }),
        { code: 'FIREBASE_AUTH_NOT_CONFIGURED' }
    );
    assert.equal(called, false);
});

test('Firebase invalid credentials produce a generic authentication error', async () => {
    await assert.rejects(
        verifyFirebasePassword('user@example.com', 'wrong-password', {
            apiKey: 'test-web-api-key',
            fetchImpl: async () => ({
                ok: false,
                status: 400,
                json: async () => ({
                    error: { message: 'INVALID_PASSWORD' }
                })
            })
        }),
        { code: 'INVALID_CREDENTIALS', message: 'Invalid username or password' }
    );
});

test('Firebase provider failures do not expose provider details', async () => {
    await assert.rejects(
        verifyFirebasePassword('user@example.com', 'test-password', {
            apiKey: 'test-web-api-key',
            fetchImpl: async () => ({
                ok: false,
                status: 503,
                json: async () => ({
                    error: { message: 'private-provider-detail' }
                })
            })
        }),
        (error) => {
            assert.equal(error.code, 'FIREBASE_AUTH_PROVIDER_ERROR');
            assert.equal(error.message.includes('private-provider-detail'), false);
            return true;
        }
    );
});
