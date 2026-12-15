import admin from "../../config/firebase.js"
import userModel from "../../models/auth/userModel.js"
import jwt from 'jsonwebtoken'
import dotenv from 'dotenv'
import { verifyFirebasePassword } from '../../services/firebasePasswordAuthService.js';

// Cấu hình dotenv
dotenv.config();

const register = async (req, res) => {
    let userRecord;
    let userProfileSaved = false;
    try {
        const { userName, email, password } = req.body;
        userRecord = await admin.auth().createUser({
            email: email,
            password: password,
            displayName: userName
        });
        await userModel.createUser(userName, userRecord.uid, email);
        userProfileSaved = true;
        res.status(201).json({
            message: "Create account successful!",
            user: {
                uid: userRecord.uid,
                email: email,
                userName: userName
            }
        });
    } catch (error) {
        if (userRecord && !userProfileSaved) {
            try {
                await admin.auth().deleteUser(userRecord.uid);
            } catch (cleanupError) {
                console.error('Unable to roll back Firebase Auth registration:', {
                    code: cleanupError.code || 'FIREBASE_USER_CLEANUP_FAILED'
                });
            }
        }
        console.error('Error creating user:', {
            code: error.code || 'USER_REGISTRATION_FAILED'
        });
        res.status(400).json({
            error: error.message || 'Failed to create user'
        });
    } 
};

const login = async (req, res) => {
    const { userName, password } = req.body;
    if(!userName || !password) {
        return res.status(400).json({
            error: 'Username and password are required'
        });
    }
    try {
        const userLogin = await userModel.loginUser.findByUsername(userName);
        const authenticatedUser = await verifyFirebasePassword(userLogin.email, password);
        if (
            authenticatedUser.email.toLowerCase() !== userLogin.email.toLowerCase() ||
            (userLogin.firebaseUid && authenticatedUser.firebaseUid !== userLogin.firebaseUid)
        ) {
            const error = new Error('Invalid username or password');
            error.code = 'INVALID_CREDENTIALS';
            throw error;
        }
        await userModel.removeLegacyPassword(userLogin.email);
        
        // Tạo JWT token
        const token = jwt.sign(
            { 
                userId: userLogin.idUser,
                email: userLogin.email,
                role: userLogin.role 
            },
            process.env.JWT_SECRET, // Sử dụng JWT_SECRET từ biến môi trường
            { expiresIn: '24h' }
        );
        
        res.status(200).json({
            message: "Login successful!",
            token: token,
            user: {
                idUser: userLogin.idUser,
                userName: userLogin.userName,
                email: userLogin.email,
                role: userLogin.role
            }
        });
    } catch (error) {
        const isInvalidCredentials = error.code === 'INVALID_CREDENTIALS';
        console.error('Error logging in:', {
            code: error.code || 'LOGIN_FAILED'
        });
        res.status(isInvalidCredentials ? 401 : error.code?.startsWith('FIREBASE_AUTH_') ? 503 : 500).json({
            error: isInvalidCredentials
                ? 'Tên đăng nhập hoặc mật khẩu không đúng'
                : error.code === 'FIREBASE_AUTH_NOT_CONFIGURED'
                    ? 'Máy chủ chưa cấu hình xác thực Firebase'
                    : 'Không thể đăng nhập lúc này'
        });
    }
};

// Admin functions
const updateUserRole = async (req, res) => {
    try {
        const { email, newRole } = req.body;
        const { role } = req.user; // Từ middleware checkAdmin

        if (role !== 'admin') {
            return res.status(403).json({
                error: 'Permission denied. Admin access required.'
            });
        }

        const updatedUser = await userModel.updateUserRole(email, newRole);
        res.status(200).json({
            message: "User role updated successfully",
            user: updatedUser
        });
    } catch (error) {
        console.error('Error updating user role:', error);
        res.status(400).json({
            error: error.message || 'Failed to update user role'
        });
    }
};

const getAllUsers = async (req, res) => {
    try {
        const { role } = req.user; // Từ middleware checkAdmin

        if (role !== 'admin') {
            return res.status(403).json({
                error: 'Permission denied. Admin access required.'
            });
        }

        const users = await userModel.getAllUsers();
        res.status(200).json({
            users: users
        });
    } catch (error) {
        console.error('Error getting users:', error);
        res.status(400).json({
            error: error.message || 'Failed to get users'
        });
    }
};

export default { register, login, updateUserRole, getAllUsers };