# MDSHOP: Full Stack Ecommerce Mobile and Web Backend Documentation

MDSHOP is a full-stack ecommerce and delivery application using a React Native/Expo frontend and Node.js/Express backend. This folder contains the API, Firebase Realtime Database integration, Cloudinary image storage and OpenStreetMap/OSRM routing services.

The frontend is in [App_ghtk-main](../App_ghtk-main/).

## Features

### Customer

- Register, login and update customer profiles.
- Browse products, manage the cart and create orders.
- Track order status and shipper location.
- Upload package photos and receive notifications.
- Ask the customer order assistant about the user's own orders.

### Shipper

- View assigned orders and route suggestions.
- Send foreground GPS locations.
- Geocode and reverse-geocode addresses.
- Complete deliveries with photos and OTP verification.

### Admin

- Manage users, products and orders.
- Monitor SLA risk and delivery-area hotspots.
- Use route estimates and read-only Copilot insights.
- Connect to the responsive admin web interface.

## Technology Stack

### Backend Libraries

- Node.js
- Express
- Firebase Admin SDK
- Firebase Realtime Database
- JWT
- Cloudinary
- Gemini API
- Socket.IO
- Expo Push notifications
- OpenStreetMap Nominatim
- OSRM
- Nodemon

## Requirements

- Node.js 22.13 or newer
- npm
- A Firebase project with Realtime Database
- A Firebase service-account key
- Optional: Cloudinary account
- Optional: Gemini API key
- Optional: Render or another Node.js hosting provider

## Project Structure

```text
AppMobile_server-main/
  server.js
  package.json
  .env.example
  src/
    config/
    controllers/
    middleware/
    models/
    routes/
    services/
    utils/
  tests/
```

## Backend Setup

### 1. Prepare Firebase

Create or select a Firebase project and enable Realtime Database.

Create a service-account key in Firebase Console and save it here:

```text
src/config/firebaseServiceAccountKey.json
```

Do not commit this file. If a key is exposed or committed, revoke it and create a replacement.

### 2. Configure environment variables

Copy the environment template:

```powershell
cd "E:\ĐNT\AppMobile_server-main"
Copy-Item .env.example .env
```

Fill in `.env`:

```env
PORT=3000
FIREBASE_DATABASE_URL=https://<project-id>-default-rtdb.firebaseio.com
FIREBASE_SERVICE_ACCOUNT_PATH=./src/config/firebaseServiceAccountKey.json
JWT_SECRET=<long-random-secret>
# DELIVERY_OTP_SECRET=<optional-dedicated-otp-secret>
CLOUDINARY_CLOUD_NAME=<cloud-name>
CLOUDINARY_API_KEY=<api-key>
CLOUDINARY_API_SECRET=<api-secret>
GEMINI_API_KEY=<gemini-api-key>
GEMINI_MODEL=gemini-3.8-flash
# NOMINATIM_CONTACT_EMAIL=<optional-contact-email>
```

Generate a JWT secret:

```powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

Keep API secrets in this backend only. Never place them in `App_ghtk-main/.env`.

Cloudinary is used for package photos and delivery proof. Gemini is optional for the order assistant and admin Copilot. Nominatim and OSRM are public services with usage limits and are intended for low-volume testing.

## Starting the Backend

Install dependencies:

```powershell
cd "E:\ĐNT\AppMobile_server-main"
npm ci
```

Start normally:

```powershell
npm start
```

Start with automatic restart:

```powershell
npm run dev
```

Verify the server:

```powershell
curl.exe http://localhost:3000/
```

Expected response:

```json
{"message":"Welcome to the server"}
```

The server listens on `0.0.0.0` and uses `PORT`, with `3000` as the local default.

## API Routes

Main route groups:

| Route | Purpose |
|---|---|
| `POST /api/register`, `POST /api/login` | Account registration and login |
| `/api/orders` | Customer order operations |
| `/api/user/*` | Customer and shipper profiles |
| `/api/customer/*` | Customer orders, maps and assistant |
| `/api/shipper/*` | Shipper assignments, maps and delivery |
| `/api/admin/*` | Product, order and admin operations |

The API root is available at `/api`. The frontend should set `EXPO_PUBLIC_API_URL` to the backend origin without `/api`.

## Testing Instructions

Run the Node test suite:

```powershell
cd "E:\ĐNT\AppMobile_server-main"
npm test
```

Start the backend and test the main route:

```powershell
npm start
curl.exe http://localhost:3000/
```

Then follow [the frontend testing guide](../App_ghtk-main/README.md).

## Connect the Frontend

After starting the backend locally, set `App_ghtk-main/.env`:

```env
EXPO_PUBLIC_API_URL=http://<computer-ipv4>:3000
```

Find the IPv4 address:

```powershell
ipconfig
```

For Expo web running on the same computer, `http://localhost:3000` is valid. For a physical phone, use the computer IPv4 address, not `localhost`.

The frontend appends `/api` automatically. Do not set a URL ending in `/api`.

## Deploy on Render

1. Push the repository to GitHub without `.env` or `firebaseServiceAccountKey.json`.
2. In Render, select **New → Web Service**.
3. Set the repository Root Directory:
   - Backend-only repository: leave the Root Directory empty.
   - Monorepo: use `AppMobile_server-main`.
4. Use Node runtime.
5. Set Build Command to `npm ci`.
6. Set Start Command to `npm start`.
7. Select the Free instance only if it meets the demo requirements.

### Add Firebase credentials on Render

Do not upload the JSON key to GitHub. In Render Environment:

1. Add a Secret File named `firebaseServiceAccountKey.json`.
2. Paste the current service-account JSON.
3. Add:

```text
FIREBASE_SERVICE_ACCOUNT_PATH=/etc/secrets/firebaseServiceAccountKey.json
```

### Add environment variables on Render

| Key | Value |
|---|---|
| `FIREBASE_DATABASE_URL` | Firebase Realtime Database URL |
| `FIREBASE_SERVICE_ACCOUNT_PATH` | `/etc/secrets/firebaseServiceAccountKey.json` |
| `JWT_SECRET` | A long random production secret |
| `DELIVERY_OTP_SECRET` | Optional dedicated HMAC secret |
| `CLOUDINARY_CLOUD_NAME` | Cloudinary cloud name |
| `CLOUDINARY_API_KEY` | Cloudinary API key |
| `CLOUDINARY_API_SECRET` | Cloudinary API secret |
| `GEMINI_API_KEY` | Gemini API key |
| `GEMINI_MODEL` | Optional, defaults to `gemini-3.8-flash` |
| `NOMINATIM_CONTACT_EMAIL` | Optional contact email |

Render supplies `PORT`; do not define a fixed public port in the service.

After deploying, open:

```text
https://<service-name>.onrender.com/
```

The root should return `{"message":"Welcome to the server"}`. Render Free services may take time to wake after inactivity.

Set the frontend deployed environment to the same HTTPS origin:

```env
EXPO_PUBLIC_API_URL=https://<service-name>.onrender.com
```

## Security and Operation Notes

- Never commit `.env`, Firebase service-account JSON or API secrets.
- Revoke credentials if they are exposed.
- CORS currently allows all origins; restrict origins before public production use.
- Render Free may sleep and is not suitable for uptime-critical production.
- Firebase passwords and authentication practices must be reviewed before using real user data.
- Delivery OTP, Firebase, Cloudinary and Gemini secrets must remain server-side.
- Public Nominatim and OSRM services have rate limits and no production SLA.
