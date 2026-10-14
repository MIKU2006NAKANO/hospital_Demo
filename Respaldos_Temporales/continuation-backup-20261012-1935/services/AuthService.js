import jwt from 'jsonwebtoken';
import UserService from './UserService.js';

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (secret) return secret;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET debe configurarse en producción');
  }
  return 'development-only-change-me-before-production';
}

function getJwtExpiration() {
  return process.env.JWT_EXPIRATION || '2h';
}

class AuthService {
  static async authenticate(username, password) {
    return UserService.verifyCredentials(username, password);
  }

  static async getActiveUser(username) {
    const user = await UserService.findByUsername(username);
    if (!user || !user.active) return null;
    const { passwordHash, twoFactorSecret, backupCodes, ...safeUser } = user;
    return safeUser;
  }

  static generateToken(user) {
    return jwt.sign(
      {
        username: user.username,
        role: user.role,
        active: user.active
      },
      getJwtSecret(),
      {
        expiresIn: getJwtExpiration()
      }
    );
  }

  static verifyToken(token) {
    if (!token) {
      throw new Error('Token no proporcionado');
    }
    return jwt.verify(token, getJwtSecret());
  }
}

export default AuthService;
