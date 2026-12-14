<p align="center">
  <img src="assets/branding/voxelyth-logo-512.jpg" alt="Voxelyth" width="160" />
</p>

# Voxelyth — Minecraft Server Orchestrator

แผงควบคุมเซิร์ฟเวอร์ Minecraft บน Windows แบบโปรแกรมเดสก์ท็อป (Tauri v2 + Bun Sidecar) คุมได้หลายเครื่องจากที่เดียว ติดตั้งง่าย มี System Tray และเช็กอัปเดตอัตโนมัติทุกครั้งที่เปิดโปรแกรม

[![Release](https://img.shields.io/github/v/release/Purrfect-axf/Minecraft?label=release)](https://github.com/Purrfect-axf/Minecraft/releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/Purrfect-axf/Minecraft/release.yml?label=build)](https://github.com/Purrfect-axf/Minecraft/actions/workflows/release.yml)

**[⬇ ดาวน์โหลด Voxelyth-Setup.exe (เวอร์ชันล่าสุด)](https://github.com/Purrfect-axf/Minecraft/releases/latest/download/Voxelyth-Setup.exe)** · [ดูไฟล์ทั้งหมดในหน้า Release (MSI / Portable / SHA-256)](https://github.com/Purrfect-axf/Minecraft/releases/latest)

---

## ทำอะไรได้บ้าง

| หมวด | ความสามารถ |
|---|---|
| **คุมเซิร์ฟเวอร์** | เปิด/ปิด/รีสตาร์ต, Console สด (สีครบ, กรอง INFO/WARN/ERROR, ค้นหา), สร้างเซิร์ฟเวอร์ใหม่ผ่าน Wizard |
| **สถานะสด** | กราฟ CPU / RAM / TPS / จำนวนผู้เล่น อัปเดตผ่าน WebSocket ไม่ต้องรีเฟรชหน้า |
| **ผู้เล่น** | รายชื่อออนไลน์, OP / Whitelist, ดูและแก้ Inventory, สถิติผู้เล่น, แชตสด |
| **ม็อด & ปลั๊กอิน** | ค้นหาและติดตั้งจาก Modrinth / CurseForge พร้อมลง dependency ให้, ส่งออก `.mrpack` ให้ฝั่ง client, ตัวช่วยอัปเกรดเวอร์ชัน |
| **โลก & ไฟล์** | สลับโลก, ตั้งเวลางานอัตโนมัติ, จัดการไฟล์, Backup / Restore |
| **ปรับแต่ง** | แก้ `server.properties` ทั้งไฟล์, MOTD + ไอคอนเซิร์ฟเวอร์, ตัวช่วยตั้ง JVM Flags (Aikar), หน้าตรวจวินิจฉัยปัญหา |
| **หลายเครื่อง** | คุมเครื่องเพื่อนผ่าน Radmin VPN / LAN จาก Sidebar เดียว, เชิญเครื่องใหม่แบบไม่ต้องตั้งค่า |
| **ทีมงาน** | เพิ่มผู้ช่วยดูแลแบบแบ่งสิทธิ์ `Admin` / `Moderator` / `Viewer` |
| **แจ้งเตือน** | ส่งสถานะเซิร์ฟเวอร์เข้า Discord Webhook (ไม่บังคับ) |

---

## เริ่มใช้งาน

### ภาพรวม

```mermaid
flowchart LR
    O["เครื่องเจ้าของ (Owner)"] -- "ส่ง owner-invite.json" --> F["เครื่องเพื่อน"]
    F -- "เปิด Voxelyth + ตั้งรหัสผ่าน" --> R["ลงทะเบียนอัตโนมัติ"]
    R -- "Radmin VPN / LAN" --> O
    GH["GitHub Releases"] -. "อัปเดตอัตโนมัติ" .-> F
```

### ฝั่งเพื่อน (เครื่องที่จะเปิดเซิร์ฟเวอร์)

1. **เตรียมเครื่อง**: ลง **Java** ให้ตรงรุ่นเซิร์ฟเวอร์ (หรือติดตั้งผ่านตัวจัดการ Java ในแอป) และเข้าวง **Radmin VPN** เดียวกับเจ้าของ (หรืออยู่ LAN เดียวกัน)
2. **ติดตั้งโปรแกรม**: ดาวน์โหลดและรันตัวติดตั้ง [`Voxelyth-Setup.exe`](https://github.com/Purrfect-axf/Minecraft/releases/latest/download/Voxelyth-Setup.exe) (หรือดูตัวเลือก `.msi` / แบบพกพา `mc-dashboard-win-x64.exe` จากหน้า [Releases ล่าสุด](https://github.com/Purrfect-axf/Minecraft/releases/latest))
3. **เปิดและเชื่อมต่อ**: เปิด **Voxelyth** จาก Shortcut บน Desktop / Start Menu → ตั้งรหัสผ่าน → วางโค้ดเชิญ `MCINVITE:v1:...` จากเจ้าของ (หรือวาง `owner-invite.json` คู่กับไฟล์ `.exe` หากใช้แบบพกพา) → กด **เริ่มต้นใช้งาน**

เสร็จแล้วเครื่องจะโผล่บน Sidebar ของเจ้าของทันที ถ้าตอนนั้นเครื่องเจ้าของปิดอยู่ โปรแกรมจะลองส่งซ้ำเองจนกว่าจะเชื่อมได้

> [!TIP]
> - Windows SmartScreen เตือนตอนเปิดครั้งแรก: กด **More info → Run anyway**
> - Firewall ถามสิทธิ์: กด **Allow access** (เจ้าของต้องเชื่อมเข้าพอร์ต `3090`)
> - ไม่มีไฟล์ `owner-invite.json`: วางโค้ดเชิญ `MCINVITE:v1:...` ในหน้าตั้งค่าแทนได้

### ฝั่งเจ้าของ (Owner)

1. ไปที่ **ตั้งค่า → เครื่องลูก & รีโมต**
2. การ์ด **0. ชวนเพื่อนเชื่อมต่ออัตโนมัติ** → กด **ดาวน์โหลดไฟล์ owner-invite.json** (หรือคัดลอกโค้ด `MCINVITE`)
3. ส่งไฟล์ให้เพื่อนพร้อมลิงก์ดาวน์โหลดด้านบน

อยากหยุดรับเครื่องใหม่ กด **พักการรับเชิญ** ถ้าไฟล์เชิญหลุดไปคนอื่น กด **รีเซ็ตรหัสเชิญ** แล้วไฟล์เก่าจะใช้ไม่ได้ทันที

> [!IMPORTANT]
> ห้ามอัปโหลด `owner-invite.json` ขึ้น GitHub หรือที่สาธารณะ ไฟล์นี้มี IP และรหัสเชิญของเครื่องเจ้าของ

### เพิ่มผู้ช่วยดูแล (ไม่ต้องลงโปรแกรม)

**ตั้งค่า → สิทธิ์ผู้ใช้งาน (Staff) → เพิ่มผู้ใช้** เลือก Role แล้วส่ง `http://<IP Radmin VPN>:3090` พร้อม username/password ให้เขาล็อกอินจากเบราว์เซอร์

---

## อัปเดตเวอร์ชัน

- **โปรแกรมเดสก์ท็อป (Installer)**: เช็กและอัปเดตอัตโนมัติบนหน้า Splash ทุกครั้งที่เปิดโปรแกรม (แบบ Steam / Discord ตรวจลายเซ็น Ed25519 จาก `latest.json`) และกดเช็กเพิ่มได้จากเมนู System Tray
- **แบบพกพา (Portable `.exe`)**: **ตั้งค่า → เครื่องลูก & รีโมต → เช็กอัปเดต** โปรแกรมโหลด `.exe` ใหม่จาก GitHub Releases ตรวจ SHA-256 สลับไฟล์ และรีสตาร์ตเอง (เจ้าของสั่งแทนเครื่องเพื่อนจาก Sidebar ได้)
- **ฝั่งปล่อยเวอร์ชัน**: แก้ `version` ให้ตรงกันทั้ง `package.json`, `src-tauri/tauri.conf.json` และ `src-tauri/Cargo.toml` แล้ว push แท็ก

```powershell
git commit -am "Release v2.2.0"
git tag v2.2.0
git push origin main --tags
```

GitHub Actions ([`release.yml`](.github/workflows/release.yml)) จะ `typecheck` → `build` → `test` → คอมไพล์ Portable `.exe` → คอมไพล์ Tauri NSIS/MSI พร้อมเซ็นลายเซ็น Ed25519 → สร้าง `latest.json` + `.sha256` → สร้าง Release ให้เอง

> [!WARNING]
> เลข `version` ใน `package.json`, `src-tauri/tauri.conf.json` และ `src-tauri/Cargo.toml` ต้องตรงกับแท็กเสมอ ถ้าไม่ตรง โปรแกรมจะเห็นว่ามีอัปเดตใหม่ตลอดเวลา

---

## สำหรับนักพัฒนา

**Stack**: Tauri v2 (Rust) · Bun 1.4.3 · Hono · Native WebSocket (`/ws`) · `bun:sqlite` (WAL) · React 19 · TypeScript · Tailwind CSS v4 · Vite (Zero-CDN ใช้ออฟไลน์ได้)

### รันจากซอร์สโค้ด

```powershell
bun install
bun run build
copy .env.example .env   # แล้วตั้ง DASHBOARD_PASSWORD และ MC_SERVERS_PATH
bun run start            # หรือดับเบิลคลิก Start-Dashboard-v2.bat
```

เปิด `http://127.0.0.1:3090` (โหมดนี้อัปเดตผ่าน `git pull` แทน GitHub Releases)

### คำสั่ง

| คำสั่ง | ใช้ทำอะไร |
|---|---|
| `bun run dev` | backend โหมด watch (ใช้คู่ `bun run dev:client`) |
| `bun run build` | build หน้าเว็บลง `dist/client/` (เทสต์บางตัวต้องใช้ ให้รันก่อน `bun test`) |
| `bun test` | unit + integration test บนโฟลเดอร์จำลอง ไม่แตะเซิร์ฟเวอร์จริง |
| `bun run typecheck` | ตรวจ TypeScript |
| `bun run build:exe` | คอมไพล์ `release/mc-dashboard-win-x64.exe` + `.sha256` (โหมดพกพา) |
| `bun run build:sidecar` | คอมไพล์ Bun Sidecar เข้า `src-tauri/binaries/` สำหรับ Tauri |
| `bun run tauri:build` | คอมไพล์ตัวติดตั้ง Desktop (NSIS `.exe` และ WiX `.msi`) |

### ค่าใน `.env`

| ตัวแปร | ค่าเริ่มต้น | ความหมาย |
|---|---|---|
| `DASHBOARD_PASSWORD` | (ต้องตั้ง) | รหัสผ่านเจ้าของ |
| `MC_SERVERS_PATH` | — | โฟลเดอร์ที่เก็บเซิร์ฟเวอร์ทั้งหมด |
| `HOST` | `127.0.0.1` | `0.0.0.0` เพื่อให้เครื่องอื่นใน LAN / Radmin เข้าได้ |
| `PORT` | `3090` | พอร์ตหน้าเว็บ |
| `PUBLIC_HOST` | — | IP ที่แสดงให้ผู้เล่นใช้ต่อเซิร์ฟเวอร์ |
| `MAX_UPLOAD_MB` | `500` | ขนาดอัปโหลดสูงสุด |
| `DISCORD_WEBHOOK_URL` | — | แจ้งเตือนเข้า Discord |

ไฟล์ `.exe` สร้าง `.env` ให้เองจาก Setup Wizard ไม่ต้องแก้มือ

---

## ความปลอดภัย

- **ล็อกอิน**: เทียบรหัสแบบ timing-safe, cookie `HttpOnly; SameSite=Strict`, ล็อกผิด 5 ครั้ง/5 นาทีจะถูกพัก (`429`)
- **เครือข่าย**: ตรวจ `Origin` ทั้ง `/api/*` และ `/ws`, ตรวจ session ตั้งแต่ขั้น WebSocket handshake
- **เชิญเครื่อง**: รหัสเชิญเทียบแบบ timing-safe, จำกัด 10 ครั้ง/5 นาที, ลบรหัสลับแบบ plaintext ทิ้งหลังลงทะเบียนสำเร็จ, หน้า Setup รับคำสั่งจากเครื่องตัวเองเท่านั้น
- **ไฟล์**: กัน path traversal, Zip Slip และ Zip Bomb, ไม่เสิร์ฟ `.ts` / `.env` / `package.json` / ฐานข้อมูล
- **อัปเดต**: บังคับ HTTPS, โหมด Desktop ตรวจลายเซ็น Ed25519 จาก `latest.json` ส่วนโหมด Portable ตรวจ SHA-256 ก่อนสลับไฟล์และย้อนกลับหากผิดพลาด
- **หน้าเว็บ**: ไม่ใช้ `dangerouslySetInnerHTML` / `innerHTML` / `eval`

> [!NOTE]
> ปิดหน้าแดชบอร์ดแล้ว เซิร์ฟเวอร์ Minecraft ที่เปิดอยู่ยังรันต่อ
