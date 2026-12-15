import { db } from "../../config/firebase.js"
import { serializeUser } from "../../utils/userSerialization.js"

const encodeEmail = (email) => {
    return email.replace(/\./g, '_dot_').replace(/@/g, '_at_');
};

const getNextUserId = async () => {
    const counterRef = db.ref('counters/userId');
    const snapshot = await counterRef.once('value');
    const currentId = snapshot.val() || 0;
    const nextId = currentId + 1;
    await counterRef.set(nextId);
    return nextId;
};

const createUser = async (userName, firebaseUid, email, role = 'customer') => {
    try {
        const idUser = await getNextUserId();
        const encodedEmail = encodeEmail(email);
        const userRef = db.ref(`users/${encodedEmail}`);

        const userData = {
            idUser: idUser,
            firebaseUid: firebaseUid,
            userName: userName,
            email: email,
            role: role, // Mặc định là customer
            status: 'active',
            createdAt: new Date().toISOString()
        };

        await userRef.set(userData);
        console.log("Create account successful");
        return userData;
    } catch (error) {
        console.error("Error:", error);
        throw error;
    }
};

const loginUser = {
    async findByUsername(username) {
        try {
            const usersRef = db.ref('users');
            const snapshot = await usersRef.once('value');
            const users = snapshot.val();
            
            if (!users) {
                const error = new Error('Invalid username or password');
                error.code = 'INVALID_CREDENTIALS';
                throw error;
            }

            for (const [key, user] of Object.entries(users)) {
                if (user.userName === username) {
                    const safeUser = { ...user };
                    delete safeUser.password;
                    return { ...safeUser, databaseKey: key };
                }
            }
            
            const error = new Error('Invalid username or password');
            error.code = 'INVALID_CREDENTIALS';
            throw error;
        } catch (error) {
            console.error("Error:", error);
            throw error;
        }
    }
};

const removeLegacyPassword = async (email) => {
    const encodedEmail = encodeEmail(email);
    await db.ref(`users/${encodedEmail}/password`).remove();
};

const updateUserRole = async (email, newRole) => {
    try {
        const encodedEmail = encodeEmail(email);
        const userRef = db.ref(`users/${encodedEmail}`);
        const snapshot = await userRef.once('value');
        const userData = snapshot.val();

        if (!userData) {
            throw new Error('User not found');
        }

        await userRef.update({ role: newRole });
        return serializeUser({ ...userData, role: newRole });
    } catch (error) {
        console.error("Error:", error);
        throw error;
    }
};

const getUserProfile = async (email) => {
    const encodedEmail = encodeEmail(email);
    const snapshot = await db.ref(`users/${encodedEmail}`).once('value');
    const userData = snapshot.val();

    if (!userData) {
        return null;
    }

    const { userName, email: userEmail, phone = '', address = '', role, status } = userData;
    return { userName, email: userEmail, phone, address, role, status };
};

const updateUserProfile = async (email, profile) => {
    const encodedEmail = encodeEmail(email);
    const userRef = db.ref(`users/${encodedEmail}`);
    const snapshot = await userRef.once('value');
    const userData = snapshot.val();

    if (!userData) {
        return null;
    }

    await userRef.update(profile);
    return {
        userName: profile.userName,
        email: userData.email,
        phone: profile.phone,
        address: profile.address,
        role: userData.role,
        status: userData.status
    };
};

const getAllUsers = async () => {
    try {
        const usersRef = db.ref('users');
        const snapshot = await usersRef.once('value');
        const users = snapshot.val();
        
        if (!users) {
            return [];
        }

        return Object.values(users).map(serializeUser);
    } catch (error) {
        console.error("Error:", error);
        throw error;
    }
};

export default {
    createUser,
    loginUser,
    removeLegacyPassword,
    updateUserRole,
    getUserProfile,
    updateUserProfile,
    getAllUsers
};