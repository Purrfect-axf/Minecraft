# MC Server Cockpit v2 (`mc-dashboard-v2`)

แผงควบคุมและบริหารเซิร์ฟเวอร์ Minecraft บน Windows ออกแบบใหม่ในสไตล์ **Graphite Ops-Cockpit** แยกตัวออกจาก v1 ชัดเจนเพื่อให้เปรียบเทียบความเร็วและใช้งานร่วมกันได้ทันที

- **Runtime & Backend**: **Bun 1.4.3** + **Hono** + **Native `Bun.serve` WebSocket (`/ws`)** + **`bun:sqlite` (WAL Mode)**
- **Frontend**: **React 19** + **TypeScript** + **Tailwind CSS v4 (`@tailwindcss/vite`)** build ลง `dist/client/` แบบ **Zero-CDN** (ใช้งานออฟไลน์ในวง LAN ได้ 100%)
- **พอร์ตเริ่มต้น**: **`3090`** (ไม่ชนกับ v1 ที่พอร์ต `3080`)

---

## จุดเด่นและการอัปเกรดเทียบกับ v1

| หัวข้อ | v1 (`mc-dashboard`) | v2 (`mc-dashboard-v2`) |
|---|---|---|
| **การตอบสนองเวลาสลับเซิร์ฟเวอร์ / อ่านสถานะ** | อ่านสถิติและ PowerShell scan ตามคำขอ (~1,000–2,500ms) | Background Telemetry Sampler (2s) + Batched Process Scan (10s) เสิร์ฟจาก cache **`< 10ms`** |
| **การอัปเดต Console และสถานะสด** | SSE / Polling หลายจุด | **Multiplexed WebSocket (`/ws`)** เส้นเดียว ส่ง `telemetry:tick`, `servers:status`, `console:replay`, `console:lines` (batch 50ms), `job:progress` |
| **Console Log** | DOM รายบรรทัดทั่วไป | **60fps Virtualized ANSI/Minecraft Console** เก็บสูงสุด 5,000 บรรทัด จูนจานสี 16 สีบนพื้น `#070a0e` + กรอง `INFO`/`WARN`/`ERROR` + ค้นหา/กระโดดตำแหน่ง |
| **ฐานข้อมูลประวัติ** | อ่านเขียนไฟล์ JSONL | **`bun:sqlite` (WAL)** เก็บ Telemetry ย้อนหลัง (`2m` / `15m` / `1h`) และ Audit Log แบบค้นหาเร็ว |
| **กราฟ & การปรับแต่งเซิร์ฟเวอร์** | — | กราฟ SVG 3 ตัวสด (CPU / RAM / TPS+ผู้เล่น), Live MOTD Editor + ครอป `server-icon.png` 64x64 ผ่าน `<canvas>`, ตัวช่วยสร้าง **Aikar's JVM Flags** + สำรอง `.bak` อัตโนมัติ, Player Profile Cards พร้อม Local SVG fallback |
| **Tactile UI & Progress** | Progress animation แบบทั่วไป | Tactile Press (`scale(0.97)` + radial press highlight), GPU `scaleX` progress bars, GPU tab indicator (`translateX` + `scaleX`), รองรับ `prefers-reduced-motion` |

---

## วิธีติดตั้งและเปิดใช้งาน

### 1. เตรียมความพร้อม
- ติดตั้ง **Bun** (ทดสอบบน `Bun 1.4.3` สำหรับ Windows) และ **Java** สำหรับรันเซิร์ฟเวอร์ Minecraft
- เข้าไปที่โฟลเดอร์โปรเจกต์แล้วติดตั้ง dependencies และ build frontend ครั้งแรก:

```powershell
cd C:\Users\ADMIN\OpenBot\Shared\mc-dashboard-v2
bun install
bun run build
```

### 2. ตั้งค่า `.env` (แนะนำ)
คัดลอก `.env.example` เป็น `.env` แล้วกำหนดรหัสผ่าน Dashboard ที่คาดเดายาก:

```env
DASHBOARD_PASSWORD=รหัสผ่านที่ปลอดภัย
MC_SERVERS_PATH=E:\MinecraftServer\Server
HOST=127.0.0.1
PORT=3090
# PUBLIC_HOST=192.168.1.100
MAX_UPLOAD_MB=500
# DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...
```

### 3. เปิดใช้งานด้วย `Start-Dashboard-v2.bat`
ดับเบิลคลิกไฟล์ `Start-Dashboard-v2.bat` (พอร์ตเริ่มต้น `3090`):
- **โหมด 1 (`127.0.0.1` — แนะนำ)**: เข้าจากเครื่องแม่เท่านั้น (`http://127.0.0.1:3090`)
- **โหมด 2 (`0.0.0.0` — LAN Access)**: เปิดให้อุปกรณ์อื่นในวง LAN (เช่น มือถือหรือคอมพิวเตอร์เพื่อน) เข้าผ่าน IP ของเครื่องได้

> **หมายเหตุ**: การปิดหน้าต่าง Dashboard จะ **ไม่** ปิดเซิร์ฟเวอร์ Minecraft ที่กำลังเปิดอยู่ และทุกการทดสอบระหว่างพัฒนาจะไม่แตะต้อง `E:\MinecraftServer\Server` หรือ `mc-dashboard` v1

---

## เช็กลิสต์ความปลอดภัย
1. **Authentication & Brute-Force Protection**: ตรวจสอบรหัสผ่านด้วย SHA-256 + `crypto.timingSafeEqual`, ออก session cookie แบบ `HttpOnly; SameSite=Strict`, ล็อกอัตราความพยายามล็อกอินผิด 5 ครั้ง / 5 นาที (ตอบกลับ `429` พร้อม `Retry-After`) และเพิกถอน session ทันทีเมื่อ Logout
2. **Origin & WebSocket Handshake Guard**: ตรวจ `Origin` บน `/api/*` และ `/ws` (อนุญาตเฉพาะ host/พอร์ตที่ตรงกับเซิร์ฟเวอร์หรือ LAN ขณะเปิด `0.0.0.0`) พร้อมตรวจ session token ตั้งแต่ขั้นตอน WebSocket handshake
3. **Static Asset Isolation**: เสิร์ฟไฟล์หน้าเว็บเฉพาะภายใน `dist/client/` เท่านั้น ไม่เปิดเผยซอร์สโค้ด `.ts`, `.env`, `package.json`, หรือไฟล์ `dashboard.sqlite` (ตอบกลับ `404`)
4. **Path Traversal, Zip Slip & Injection Protection**:
   - บังคับผ่าน `ServerPaths` ในทุกคำสั่งไฟล์, backup, icon และ installer
   - `safeUnzip` ตรวจ `..` / path นอกโฟลเดอร์ / จำกัดจำนวนไฟล์และขนาดรวมเพื่อกัน Zip Slip และ Zip Bomb
   - ใช้ Allowlist สำหรับ `difficulty` และ `gamemode` ใน Quick Settings และคำสั่งผู้เล่น
   - แปลง ANSI และรหัสสี Minecraft (`§`/`&`) เป็น React `<span>` elements โดย **ไม่ใช้ `dangerouslySetInnerHTML`**

---

## คำสั่งพัฒนาและตรวจสอบคุณภาพ

```powershell
# ตรวจสอบ TypeScript แบบ Strict
bun run typecheck

# Build Frontend (React 19 + Vite + Tailwind v4 -> dist/client/)
bun run build

# รัน Unit + Integration Tests ทั้งหมดบนโฟลเดอร์จำลองแยกอิสระ
bun test

# รัน Backend ในโหมด Watch ระหว่างพัฒนา (คู่กับ bun run dev:client)
bun run dev
```
