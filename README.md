<div align="center">
  <img src="assets/branding/voxelyth-logo-512.jpg" alt="Voxelyth" width="170" />

  <h1>Voxelyth</h1>
  <p><strong>Minecraft Server Orchestrator สำหรับ Windows</strong><br />
  แผงควบคุมเซิร์ฟเวอร์ Minecraft แบบโปรแกรมเดสก์ท็อป (Tauri v2 + Bun Sidecar)<br />
  จัดการได้หลายเครื่องจากหน้าเดียว มี System Tray และอัปเดตอัตโนมัติทุกครั้งที่เปิดโปรแกรม</p>

  <p>
    <a href="https://github.com/Purrfect-axf/Voxelyth/releases/latest">
      <img src="https://img.shields.io/github/v/release/Purrfect-axf/Voxelyth?label=release" alt="Release" />
    </a>
    <a href="https://github.com/Purrfect-axf/Voxelyth/actions/workflows/release.yml">
      <img src="https://img.shields.io/github/actions/workflow/status/Purrfect-axf/Voxelyth/release.yml?label=build" alt="Build" />
    </a>
  </p>

  <p>
    <strong><a href="https://github.com/Purrfect-axf/Voxelyth/releases/latest/download/Voxelyth-Setup.exe">⬇ ดาวน์โหลด Voxelyth-Setup.exe (เวอร์ชันล่าสุด)</a></strong>
    &nbsp;·&nbsp;
    <a href="https://github.com/Purrfect-axf/Voxelyth/releases/latest">ไฟล์ทั้งหมดใน Release (MSI / Portable / SHA-256)</a>
  </p>

  <p><sub>Free code signing provided by <a href="https://signpath.io/">SignPath.io</a>, certificate by <a href="https://signpath.org/">SignPath Foundation</a>. ดู <a href="CODE_SIGNING.md">Code Signing Policy &amp; Privacy Policy</a></sub></p>
</div>

---

## ความสามารถหลัก

| หมวด | รายละเอียด |
|---|---|
| **โปรแกรมเดสก์ท็อป** | ติดตั้งบน Windows พร้อม Shortcut Desktop / Start Menu, ย่อลง System Tray ไม่ดับเซิร์ฟเวอร์, เช็กและอัปเดตอัตโนมัติบนหน้า Splash (ตรวจลายเซ็น Ed25519) |
| **ควบคุมเซิร์ฟเวอร์** | เปิด/ปิด/รีสตาร์ต, Console สดพร้อมสีและการกรอง `INFO`/`WARN`/`ERROR`, ตัวช่วยสร้างเซิร์ฟเวอร์ใหม่, จัดการและดาวน์โหลด Java Runtime อัตโนมัติ |
| **มอนิเตอร์แบบเรียลไทม์** | กราฟ CPU / RAM / TPS / จำนวนผู้เล่น อัปเดตผ่าน WebSocket โดยไม่ต้องรีเฟรชหน้า |
| **ผู้เล่น & ชุมชน** | รายชื่อผู้เล่นออนไลน์, OP / Whitelist, ดูและแก้ Inventory + Snapshot, สถิติผู้เล่น, แชตสด, หน้าแชร์ลิงก์เข้าเซิร์ฟเวอร์สาธารณะ (Public Join Page) |
| **ม็อด & ปลั๊กอิน** | ค้นหาและติดตั้งจาก Modrinth / CurseForge พร้อม dependency, ลากวางไฟล์ `.jar` ติดตั้งตรง, ส่งออก `.mrpack` ให้ฝั่งผู้เล่น, ตัวช่วยอัปเกรดเวอร์ชัน |
| **โลก ไฟล์ & สำรองข้อมูล** | สลับโลก, ตั้งเวลางานอัตโนมัติ (Scheduler), ตัวจัดการไฟล์พร้อม Modal เลือกโฟลเดอร์, Backup / Restore ครบทุกมิติ |
| **ปรับแต่ง & วินิจฉัย** | แก้ `server.properties` เต็มรูปแบบ, MOTD + ไอคอนเซิร์ฟเวอร์, ตั้งค่า JVM Flags (Aikar), วิเคราะห์ Crash Report และ Performance Doctor |
| **จัดการหลายเครื่อง (Multi-Node)** | คุมเครื่องลูกหลายเครื่องผ่าน Radmin VPN / LAN จาก Sidebar เดียว พร้อมระบบเชื่อมเครื่องลูกอัตโนมัติด้วยไฟล์หรือโค้ดเชิญ |
| **ทีมงาน & แจ้งเตือน** | เพิ่มผู้ดูแลแบบแบ่งสิทธิ์ `Admin` / `Moderator` / `Viewer` และส่งแจ้งเตือนสถานะเข้า Discord Webhook |

---

## เริ่มใช้งาน

### สถาปัตยกรรมหลายเครื่อง (Multi-Node)

```mermaid
flowchart LR
    M["เครื่องหลัก (Master / Owner)"] -- "ส่งไฟล์/โค้ดเชิญ" --> W["เครื่องลูก (Worker Node)"]
    W -- "ติดตั้ง Voxelyth + ตั้งรหัสผ่าน" --> R["ลงทะเบียนอัตโนมัติ"]
    R -- "Radmin VPN / LAN" --> M
    GH["GitHub Releases"] -. "อัปเดตอัตโนมัติ" .-> M
    GH -. "อัปเดตอัตโนมัติ" .-> W
```

### 1. ใช้งานเครื่องเดียว หรือตั้งค่าเครื่องหลัก (Master / Owner)

1. ดาวน์โหลดและติดตั้ง [`Voxelyth-Setup.exe`](https://github.com/Purrfect-axf/Voxelyth/releases/latest/download/Voxelyth-Setup.exe) (หรือดูตัวเลือก `.msi` / แบบพกพา `mc-dashboard-win-x64.exe` ที่ [Releases ล่าสุด](https://github.com/Purrfect-axf/Voxelyth/releases/latest))
2. เปิด **Voxelyth** จาก Desktop หรือ Start Menu → ตั้งรหัสผ่านผู้ดูแลและโฟลเดอร์เก็บเซิร์ฟเวอร์ในหน้า Setup Wizard
3. หากต้องการเชื่อมต่อเครื่องลูกเพิ่ม ให้ไปที่ **ตั้งค่า → เครื่องลูก & รีโมต** แล้วดาวน์โหลดไฟล์ `owner-invite.json` หรือคัดลอกโค้ดเชิญ `MCINVITE:v1:...`

> [!IMPORTANT]
> ห้ามอัปโหลด `owner-invite.json` หรือโค้ด `MCINVITE` ขึ้นที่สาธารณะ เพราะมี IP และรหัสเชิญของเครื่องหลัก

หากต้องการหยุดรับเครื่องลูกใหม่สามารถกด **พักการรับเชิญ** และหากไฟล์เชิญรั่วไหลให้กด **รีเซ็ตรหัสเชิญ** เพื่อยกเลิกไฟล์เก่าทันที

### 2. เชื่อมต่อเครื่องลูก (Worker Node)

1. **เตรียมเครือข่าย**: ให้เครื่องลูกอยู่ในวง **Radmin VPN** หรือ **LAN** เดียวกับเครื่องหลัก (ส่วน Java สามารถติดตั้งเพิ่มผ่านตัวจัดการ Java ในแอปได้)
2. **ติดตั้งโปรแกรม**: ดาวน์โหลดและรัน [`Voxelyth-Setup.exe`](https://github.com/Purrfect-axf/Voxelyth/releases/latest/download/Voxelyth-Setup.exe)
3. **เปิดและลงทะเบียน**: เปิด **Voxelyth** → ตั้งรหัสผ่านเครื่องลูก → วางโค้ดเชิญ `MCINVITE:v1:...` จากเครื่องหลัก (หรือวาง `owner-invite.json` คู่กับ `.exe` หากใช้แบบพกพา) → กด **เริ่มต้นใช้งาน**

เมื่อเสร็จสิ้น เครื่องลูกจะปรากฏบน Sidebar ของเครื่องหลักทันที และหากขณะนั้นเครื่องหลักปิดอยู่ โปรแกรมจะพยายามเชื่อมต่อซ้ำให้อัตโนมัติ

> [!TIP]
> - **Windows SmartScreen** เตือนตอนเปิดครั้งแรก: กด **More info → Run anyway**
> - **Windows Firewall** ถามสิทธิ์เครือข่าย: กด **Allow access** เพื่อให้เครื่องหลักเชื่อมเข้าพอร์ต `3090` ได้

### 3. เพิ่มผู้ช่วยดูแลผ่านเบราว์เซอร์ (Staff)

ไปที่ **ตั้งค่า → สิทธิ์ผู้ใช้งาน (Staff) → เพิ่มผู้ใช้** เลือกสิทธิ์ (`Admin` / `Moderator` / `Viewer`) แล้วส่งลิงก์ `http://<IP>:3090` พร้อมบัญชีผู้ใช้ให้ล็อกอินผ่านเบราว์เซอร์ได้ทันทีโดยไม่ต้องติดตั้งโปรแกรม

---

## การอัปเดตเวอร์ชัน

- **โปรแกรมเดสก์ท็อป (Installer)**: ตรวจสอบและอัปเดตอัตโนมัติบนหน้า Splash ทุกครั้งที่เปิดโปรแกรม (ตรวจลายเซ็นดิจิทัล Ed25519 จาก `latest.json`) และสั่งเช็กเพิ่มได้จากเมนู System Tray
- **แบบพกพา (Portable `.exe`)**: ไปที่ **ตั้งค่า → เครื่องลูก & รีโมต → เช็กอัปเดต** โปรแกรมจะดาวน์โหลด `.exe` ใหม่จาก GitHub Releases ตรวจ SHA-256 สลับไฟล์ และรีสตาร์ตเอง (เครื่องหลักสั่งอัปเดตเครื่องลูกจาก Sidebar ได้)
- **การปล่อย Release ใหม่**: อัปเดตเลข `version` ให้ตรงกันทั้ง 3 ไฟล์ (`package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`) แล้ว push แท็ก

```powershell
git commit -am "Release vX.Y.Z"
git tag vX.Y.Z
git push origin main --tags
```

GitHub Actions ([`release.yml`](.github/workflows/release.yml)) จะรัน `typecheck` → `build` → `test` → คอมไพล์ Portable `.exe` → คอมไพล์ Tauri NSIS/MSI พร้อมเซ็น Ed25519 → สร้างสำเนาชื่อคงที่ `Voxelyth-Setup.exe`, `latest.json`, และ `.sha256` → เผยแพร่ GitHub Release อัตโนมัติ

> [!WARNING]
> เลข `version` ใน `package.json`, `src-tauri/tauri.conf.json` และ `src-tauri/Cargo.toml` ต้องตรงกับแท็ก `vX.Y.Z` เสมอ มิฉะนั้นตัวอัปเดตจะมองว่ามีเวอร์ชันใหม่ตลอดเวลา

---

## สำหรับนักพัฒนา

**Tech Stack**: Tauri v2 (Rust) · Bun 1.4.3 · Hono · Native WebSocket (`/ws`) · `bun:sqlite` (WAL) · React 19 · TypeScript · Tailwind CSS v4 · Vite (Zero-CDN ทำงานออฟไลน์ได้)

### รันจากซอร์สโค้ด

```powershell
bun install
bun run build
copy .env.example .env   # ตั้ง DASHBOARD_PASSWORD และ MC_SERVERS_PATH
bun run start            # หรือเปิดผ่าน bun run tauri:dev
```

เปิด `http://127.0.0.1:3090` (โหมดรันจากซอร์สโค้ดอัปเดตผ่าน `git pull` แทน GitHub Releases)

### คำสั่งสำคัญ

| คำสั่ง | หน้าที่ |
|---|---|
| `bun run dev` | รัน Backend โหมด watch (ใช้คู่ `bun run dev:client`) |
| `bun run build` | Build หน้าเว็บลง `dist/client/` (จำเป็นต้องรันก่อน `bun test`) |
| `bun test` | รันชุดทดสอบ Unit + Integration บนโฟลเดอร์จำลอง |
| `bun run typecheck` | ตรวจ TypeScript ทั้งโปรเจกต์ |
| `bun run build:exe` | คอมไพล์ `release/mc-dashboard-win-x64.exe` + `.sha256` (แบบพกพา) |
| `bun run build:sidecar` | คอมไพล์ Bun Sidecar เข้า `src-tauri/binaries/` สำหรับ Tauri |
| `bun run tauri:build` | คอมไพล์ตัวติดตั้ง Desktop (NSIS `.exe` และ WiX `.msi`) |

### ตัวแปรสภาพแวดล้อม (`.env`)

| ตัวแปร | ค่าเริ่มต้น | ความหมาย |
|---|---|---|
| `DASHBOARD_PASSWORD` | *(ต้องตั้ง)* | รหัสผ่านบัญชีผู้ดูแลหลัก |
| `MC_SERVERS_PATH` | — | โฟลเดอร์ที่เก็บเซิร์ฟเวอร์ทั้งหมด |
| `HOST` | `127.0.0.1` | ตั้งเป็น `0.0.0.0` เพื่อให้เข้าถึงผ่าน LAN / Radmin VPN ได้ |
| `PORT` | `3090` | พอร์ตของเซิร์ฟเวอร์แผงควบคุม |
| `PUBLIC_HOST` | — | IP หรือโดเมนที่แสดงให้ผู้เล่นใช้เชื่อมต่อเซิร์ฟเวอร์ |
| `MAX_UPLOAD_MB` | `500` | ขนาดไฟล์อัปโหลดสูงสุดต่อครั้ง |
| `DISCORD_WEBHOOK_URL` | — | Webhook สำหรับส่งแจ้งเตือนเข้า Discord |

*(โปรแกรมเดสก์ท็อปและไฟล์ `.exe` จะสร้าง `.env` ให้เองผ่าน Setup Wizard โดยไม่ต้องแก้ไขด้วยมือ)*

---

## ความปลอดภัย

- **การยืนยันตัวตน**: เทียบรหัสผ่านแบบ timing-safe, ใช้ Cookie `HttpOnly; SameSite=Strict`, จำกัดการล็อกอินผิด 5 ครั้ง/5 นาที (`429`)
- **เครือข่าย**: ตรวจสอบ `Origin` ทั้ง `/api/*` และ `/ws`, ยืนยัน Session ตั้งแต่ขั้น WebSocket handshake
- **การเชื่อมต่อเครื่องลูก**: เทียบรหัสเชิญแบบ timing-safe, จำกัด 10 ครั้ง/5 นาที, ล้างรหัสลับแบบ plaintext หลังลงทะเบียนสำเร็จ และจำกัดหน้า Setup เฉพาะ localhost
- **ระบบไฟล์**: ป้องกัน Path Traversal, Zip Slip และ Zip Bomb พร้อมบล็อกการเข้าถึง `.ts` / `.env` / `package.json` / ไฟล์ฐานข้อมูล
- **การอัปเดต**: บังคับ HTTPS, โหมด Desktop ตรวจลายเซ็น Ed25519 จาก `latest.json` ส่วนโหมด Portable ตรวจ SHA-256 และย้อนกลับอัตโนมัติหากผิดพลาด
- **หน้าเว็บ**: ไม่ใช้ `dangerouslySetInnerHTML`, `innerHTML`, `eval` และไม่มีการโหลดสคริปต์จาก CDN ภายนอก

> [!NOTE]
> เมื่อปิดหน้าต่าง **Voxelyth** ด้วยปุ่ม `X` โปรแกรมจะย่อลง System Tray โดยไม่ปิดเซิร์ฟเวอร์ Minecraft ที่กำลังทำงานอยู่

---

## Code Signing & License

- **Code Signing Policy:** Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/). ดูรายละเอียดนโยบายการเซ็นไฟล์ บทบาททีม และนโยบายความเป็นส่วนตัวได้ที่ [`CODE_SIGNING.md`](CODE_SIGNING.md)
- **License:** เผยแพร่ภายใต้สัญญาอนุญาต [MIT License](LICENSE)
