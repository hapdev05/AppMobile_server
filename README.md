# Backend SFlash

Backend REST API cho hệ thống vận chuyển và giao hàng SFlash, được xây dựng bằng Node.js, Express và Firebase Realtime Database. Đây là ứng dụng quản lý đơn vận chuyển: khách hàng tạo đơn từ thông tin người gửi/người nhận, admin xác nhận và phân công shipper, shipper theo dõi tuyến và cập nhật trạng thái giao hàng. Backend cũng hỗ trợ JWT theo vai trò, bản đồ, thông báo Expo, upload ảnh kiện hàng và trợ lý AI.

Frontend tương ứng nằm trong thư mục [App_ghtk-main](../App_ghtk-main/).

## Công nghệ

- Node.js ESM (`"type": "module"`)
- Express 4
- Firebase Admin SDK và Realtime Database
- JWT Bearer Authentication
- Cloudinary
- Gemini API
- Expo Push Notifications
- Nominatim cho geocoding và OSRM cho routing
- Nodemon cho development

> Dự án khai báo `socket.io` trong `package.json`, nhưng backend hiện tại chưa khởi tạo Socket.IO hoặc sử dụng realtime socket.

## Yêu cầu

- Node.js 18 trở lên; khuyến nghị Node.js 20 hoặc mới hơn
- npm
- Firebase project có Realtime Database
- Firebase service-account JSON
- Tùy chọn: Cloudinary account
- Tùy chọn: Gemini API key

## Cấu trúc thư mục

```text
AppMobile_server-main/
├── server.js
├── package.json
├── package-lock.json
├── .env.example
├── src/
│   ├── config/
│   ├── controllers/
│   ├── middleware/
│   ├── models/
│   ├── routes/
│   ├── services/
│   ├── utils/
│   └── data/img/
└── tests/
    └── domain.test.js
```

## Cài đặt local

### 1. Cài dependencies

```powershell
cd "E:\ĐNT\AppMobile_server-main"
npm ci
```

### 2. Cấu hình Firebase

Tạo service account trong Firebase Console, sau đó lưu key tại:

```text
src/config/firebaseServiceAccountKey.json
```

Key mặc định được đọc theo `FIREBASE_SERVICE_ACCOUNT_PATH`; nếu biến này không được đặt, backend tìm key tại đường dẫn trên.

Không commit file key. Nếu key bị lộ, revoke key cũ và tạo key mới.

### 3. Tạo file môi trường

```powershell
Copy-Item .env.example .env
```

Nội dung `.env`:

```env
PORT=3000

FIREBASE_DATABASE_URL=https://your-project-default-rtdb.firebaseio.com
FIREBASE_SERVICE_ACCOUNT_PATH=./src/config/firebaseServiceAccountKey.json
FIREBASE_WEB_API_KEY=<firebase-web-api-key>

JWT_SECRET=replace_with_a_long_random_secret
# DELIVERY_OTP_SECRET=replace_with_another_long_random_secret

CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret

GEMINI_API_KEY=your_gemini_api_key
GEMINI_MODEL=gemini-3.8-flash
# NOMINATIM_CONTACT_EMAIL=you@example.com
```

Tạo JWT secret ngẫu nhiên:

```powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

`DELIVERY_OTP_SECRET` là tùy chọn; khi không có, backend dùng `JWT_SECRET`.

`FIREBASE_WEB_API_KEY` được dùng để kiểm tra mật khẩu qua Firebase Authentication. Lấy key tại **Firebase Console → Project settings → General → Web API Key**; có thể cần bật Identity Toolkit API trong Google Cloud. Mật khẩu chỉ được gửi tới Firebase Authentication qua HTTPS, không được ghi vào Realtime Database. Không dùng API key này thay cho service-account credential.

Tài khoản cũ có thể còn trường `password` dạng văn bản trong Realtime Database. Trước tiên chạy kiểm tra chỉ đọc:

```powershell
npm run migrate:remove-plaintext-passwords
```

Sau khi xem kết quả dry run và sao lưu Realtime Database, chạy migration thực tế:

```powershell
npm run migrate:remove-plaintext-passwords -- --apply
```

Ở chế độ xem trước, script thống kê các tài khoản cần liên kết/tạo trong Firebase Authentication nhưng không thay đổi dữ liệu. Khi chạy `--apply`, tài khoản thiếu trong Firebase Authentication sẽ được tạo bằng email/mật khẩu legacy hiện có, sau đó UID được lưu vào hồ sơ và trường `password` bị xóa. Các bản ghi thiếu email/mật khẩu hợp lệ hoặc có lỗi xác thực được giữ lại để xử lý thủ công. Script không in email hay mật khẩu ra log. Kiểm tra số bản ghi bị bỏ qua/lỗi sau khi áp dụng; các bản ghi đó vẫn cần xử lý thủ công.

`GEMINI_MODEL` là tùy chọn và mặc định là `gemini-3.8-flash`. Customer assistant dành tối đa 9 giây, tối đa 2,8 giây cho mỗi model và thử lần lượt các model dự phòng khi gặp timeout hoặc lỗi tạm thời từ provider.

Địa chỉ người nhận được chọn trên bản đồ sẽ lưu cả tọa độ để tuyến shipper và bản đồ theo dõi không phải geocode lại. Đơn cũ chưa có tọa độ được tra bằng Nominatim; nếu không tìm thấy, shipper có thể ghim vị trí người nhận trên bản đồ một lần để bổ sung vào đơn. Routing đường bộ thử OSRM thứ hai khi provider đầu lỗi hoặc trả `NoRoute`, mở rộng bán kính tìm đường gần điểm ghim và vẫn trả danh sách điểm khi không thể tính ETA.

### 4. Chạy backend

Chạy bình thường:

```powershell
npm start
```

Chạy với Nodemon:

```powershell
npm run dev
```

Backend lắng nghe `0.0.0.0:PORT`; `PORT` mặc định là `3000`.

Kiểm tra server:

```powershell
curl.exe http://localhost:3000/
```

Phản hồi:

```json
{"message":"Welcome to the server"}
```

## API Routes

Tất cả route đều nằm dưới prefix `/api`, trừ route test `/` và static `/data/img`.

### Xác thực

| Method | Endpoint | Quyền |
|---|---|---|
| `POST` | `/api/register` | Public |
| `POST` | `/api/login` | Public |
| `GET` | `/api/users` | Admin |
| `PUT` | `/api/user/role` | Admin |

### Đơn hàng

| Method | Endpoint | Quyền |
|---|---|---|
| `POST` | `/api/orders` | Authenticated user |

### Khách hàng

| Method | Endpoint | Quyền |
|---|---|---|
| `GET` | `/api/customer/orders` | Customer |
| `GET` | `/api/customer/orders/:orderId` | Customer |
| `GET` | `/api/customer/orders/:orderId/estimate` | Customer |
| `POST` | `/api/customer/orders/:orderId/review` | Customer, sau khi giao |
| `GET` | `/api/customer/orders/:orderId/destination` | Customer |
| `GET` | `/api/customer/orders/:orderId/shipper-location` | Customer |
| `POST` | `/api/customer/assistant` | Customer |
| `PUT` | `/api/customer/push-token` | Customer |
| `DELETE` | `/api/customer/push-token` | Customer |
| `GET` | `/api/customer/location/geocode` | Customer |
| `GET` | `/api/customer/location/reverse-geocode` | Customer |

### Shipper

| Method | Endpoint | Quyền |
|---|---|---|
| `GET` | `/api/shipper/orders` | Shipper |
| `GET` | `/api/shipper/orders/:orderId` | Shipper |
| `POST` | `/api/shipper/route-plan` | Shipper |
| `PUT` | `/api/shipper/orders/:orderId/status` | Shipper |
| `POST` | `/api/shipper/orders/:orderId/delivery-failure` | Shipper được phân công |
| `PUT` | `/api/shipper/orders/:orderId/location` | Shipper |
| `PUT` | `/api/shipper/location/current` | Shipper |
| `GET` | `/api/shipper/map/geocode` | Shipper |
| `GET` | `/api/shipper/map/reverse-geocode` | Shipper |
| `GET` | `/api/shipper/map/directions` | Shipper |
| `PUT` | `/api/shipper/push-token` | Shipper |
| `DELETE` | `/api/shipper/push-token` | Shipper |

### Quản trị viên

| Method | Endpoint | Quyền |
|---|---|---|
| `GET` | `/api/admin/users` | Admin |
| `PUT` | `/api/admin/user/role` | Admin |
| `DELETE` | `/api/admin/user` | Admin |
| `GET` | `/api/admin/orders` | Admin |
| `GET` | `/api/admin/reviews` | Admin |
| `GET` | `/api/admin/orders/:orderId/estimate` | Admin |
| `PUT` | `/api/admin/order/:orderId/status` | Admin |
| `POST` | `/api/admin/orders/:orderId/cancel` | Admin |
| `PUT` | `/api/admin/order/:orderId/assign` | Admin |
| `GET` | `/api/admin/dashboard/stats` | Admin |
| `GET` | `/api/admin/insights/sla` | Admin |
| `POST` | `/api/admin/copilot/query` | Admin |
| `PUT` | `/api/admin/push-token` | Admin |
| `DELETE` | `/api/admin/push-token` | Admin |

### Hồ sơ người dùng

| Method | Endpoint | Quyền |
|---|---|---|
| `GET` | `/api/user/customer/info` | Customer |
| `GET` | `/api/user/customer/profile` | Customer |
| `PUT` | `/api/user/customer/profile` | Customer |
| `GET` | `/api/user/shipper/info` | Shipper |
| `GET` | `/api/user/shipper/profile` | Shipper |
| `PUT` | `/api/user/shipper/profile` | Shipper |

Các request được bảo vệ gửi JWT:

```http
Authorization: Bearer <jwt-token>
```

Ảnh lưu trong `src/data/img` có thể truy cập bằng:

```text
http://localhost:3000/data/img/<ten-file>
```

## Kết nối frontend

Trong `App_ghtk-main/.env` đặt backend origin, không kèm `/api`:

```env
EXPO_PUBLIC_API_URL=http://<ip-may-tinh>:3000
```

Lấy IPv4 trên Windows:

```powershell
ipconfig
```

- Máy web chạy cùng máy backend: có thể dùng `http://localhost:3000`
- Máy điện thoại thật: dùng IPv4 của máy chạy backend
- Frontend tự thêm `/api` bằng `src/config/api.config.ts`

## Test

Chạy test domain bằng Node test runner:

```powershell
cd "E:\ĐNT\AppMobile_server-main"
npm test
```

Test suite hiện tại tập trung vào validation, access control, delivery estimate, route, OTP, Gemini, Cloudinary và serialization.

## Giám sát API runtime

Dashboard admin hiển thị request đã hoàn tất, lỗi HTTP 5xx, P95 độ trễ ước lượng, heap/RAM và uptime. Dữ liệu được lấy từ endpoint cần quyền admin:

```text
GET /api/admin/operations/telemetry
```

Metrics được tổng hợp trong bộ nhớ của từng Node.js process, trên cửa sổ 5 phút; bộ đếm và uptime bắt đầu lại sau khi process khởi động/deploy. P95 là cận trên ước lượng từ các bucket độ trễ, không phải percentile chính xác. Nếu deploy nhiều instance, dashboard hiện tại chỉ phản ánh instance nhận request của lần gọi đó, không gộp metrics giữa các instance. Đây là quan sát runtime cơ bản, không thay thế load test, giám sát tập trung hoặc hệ thống autoscaling.

## Deploy

Ví dụ deploy backend trên Render:

1. Không commit `.env` hoặc `firebaseServiceAccountKey.json`.
2. Tạo Web Service mới và trỏ Root Directory tới `AppMobile_server-main` nếu project là monorepo.
3. Build command: `npm ci`
4. Start command: `npm start`
5. Render cung cấp `PORT`; không cần đặt cứng public port.

Tạo Secret File trên Render với tên `firebaseServiceAccountKey.json`, sau đó đặt:

```text
FIREBASE_SERVICE_ACCOUNT_PATH=/etc/secrets/firebaseServiceAccountKey.json
```

Các biến môi trường production:

| Key | Bắt buộc |
|---|---|
| `FIREBASE_DATABASE_URL` | Có |
| `FIREBASE_SERVICE_ACCOUNT_PATH` | Có |
| `JWT_SECRET` | Có |
| `DELIVERY_OTP_SECRET` | Không |
| `CLOUDINARY_CLOUD_NAME` | Không |
| `CLOUDINARY_API_KEY` | Không |
| `CLOUDINARY_API_SECRET` | Không |
| `GEMINI_API_KEY` | Không |
| `GEMINI_MODEL` | Không |
| `NOMINATIM_CONTACT_EMAIL` | Không |

Sau deploy, root service phải trả:

```json
{"message":"Welcome to the server"}
```
