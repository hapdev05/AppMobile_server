import { auth, db } from '../src/config/firebase.js';

const applyChanges = process.argv.includes('--apply');
const snapshot = await db.ref('users').once('value');
const users = snapshot.val() || {};
let found = 0;
let eligible = 0;
let accountsToCreate = 0;
let removed = 0;
let skipped = 0;
let failures = 0;

const getFirebaseUserByEmail = async (email) => {
    try {
        return await auth.getUserByEmail(email);
    } catch (error) {
        if (error.code === 'auth/user-not-found') return null;
        throw error;
    }
};

for (const [userKey, user] of Object.entries(users)) {
    if (!user || !Object.prototype.hasOwnProperty.call(user, 'password')) continue;
    found += 1;

    try {
        if (
            typeof user.email !== 'string' ||
            typeof user.password !== 'string' ||
            !user.email.trim() ||
            !user.password
        ) {
            skipped += 1;
            continue;
        }

        let firebaseUser = null;
        if (user.firebaseUid) {
            try {
                const userByUid = await auth.getUser(user.firebaseUid);
                if (userByUid.email?.toLowerCase() === user.email.toLowerCase()) {
                    firebaseUser = userByUid;
                }
            } catch (error) {
                if (error.code !== 'auth/user-not-found') throw error;
            }
        }
        firebaseUser ||= await getFirebaseUserByEmail(user.email);

        if (!firebaseUser) {
            accountsToCreate += 1;
            if (applyChanges) {
                firebaseUser = await auth.createUser({
                    email: user.email,
                    password: user.password,
                    displayName: user.userName || undefined
                });
            } else {
                eligible += 1;
                continue;
            }
        }

        eligible += 1;
        if (applyChanges) {
            await db.ref(`users/${userKey}`).update({
                firebaseUid: firebaseUser.uid,
                password: null
            });
            removed += 1;
        }
    } catch (error) {
        failures += 1;
        console.error('Unable to verify or remove one legacy password field:', {
            code: error.code || 'LEGACY_PASSWORD_MIGRATION_FAILED'
        });
    }
}

console.info('Legacy password migration summary:', {
    mode: applyChanges ? 'apply' : 'dry-run',
    recordsWithLegacyPassword: found,
    linkedOrCreatedFirebaseAccounts: eligible,
    accountsToCreate,
    removed,
    skippedWithoutUsableCredentials: skipped,
    failures
});

if (failures > 0) process.exitCode = 1;
