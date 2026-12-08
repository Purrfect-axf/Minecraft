# คู่มือติดตั้งใช้งานข้ามเครื่อง (Radmin VPN + Multi-Node + Auto-Update)

คู่มือนี้ใช้สำหรับเชื่อมต่อ **เครื่องหลัก (Owner)** กับ **เครื่องเพื่อน (Remote Node)** ผ่าน Radmin VPN และเปิดใช้งานระบบอัปเดตโค้ดอัตโนมัติจาก GitHub

---

## ส่วนที่ 1: ฝั่ง Owner (เครื่องหลัก)

### 1.1 นำโปรเจกต์ขึ้น GitHub ครั้งแรก
ทำในโฟลเดอร์ `mc-dashboard-v2`:

```powershell
git init
git add .
git commit -m "Initial dashboard setup"
git branch -M main
git remote add origin https://github.com/Purrfect-axf/Minecraft.git
git push -u origin main
```

> ไฟล์ `.env`, `data/` (ฐานข้อมูล SQLite), และ `servers/` ถูกกันไว้ใน `.gitignore` แล้ว จะไม่ถูกอัปโหลดขึ้น GitHub

### 1.2 เพิ่มเครื่องเพื่อน (Remote Node)
1. ให้เพื่อนส่ง **IP ใน Radmin VPN** (เช่น `26.88.12.5`) และ **Local Node Token** มาให้
2. เปิดหน้า Dashboard ของ Owner ไปที่แท็บ **ตั้งค่า → เครื่องลูก & รีโมต**
3. ในหัวข้อ **2. รายชื่อเครื่องลูกที่เชื่อมต่อได้** กรอก:
   - **ชื่อเครื่องลูก**: เช่น `เครื่องเพื่อน A`
   - **URL เครื่องลูก**: เช่น `http://26.88.12.5:3090`
   - **Local Node Token ของเครื่องลูก**: วาง Token จากเครื่องเพื่อน
4. กด **เพิ่มเครื่องลูก** แล้วสามารถสลับไปควบคุมเครื่องเพื่อนจาก Dropdown มุมซ้ายบนใน Sidebar หรือสั่งอัปเดตระยะไกลได้ทันที

### 1.3 อัปเดตโค้ดและส่งให้เพื่อนอัปเดตตาม
เมื่อ Owner แก้โค้ดใหม่แล้ว push ขึ้น GitHub:

```powershell
git add .
git commit -m "Update dashboard features"
git push origin main
```

จากนั้น Owner สามารถ:
- สลับเลือกเครื่องเพื่อนใน Sidebar แล้วกด **ตั้งค่า → เครื่องลูก & รีโมต → เช็กอัปเดตจาก GitHub → อัปเดตและรีสตาร์ตแดชบอร์ด** ได้จากระยะไกล
- หรือให้เพื่อนปิด/เปิด `Start-Dashboard-v2.bat` ใหม่ (จะอัปเดตอัตโนมัติก่อนเปิดเว็บให้ทันที)

---

## ส่วนที่ 2: ฝั่งเพื่อน (เครื่องลูก / Host เซิร์ฟเวอร์)

### 2.1 เตรียมโปรแกรมที่ต้องมีในเครื่อง
1. **Bun**: ดาวน์โหลดและติดตั้งจาก [bun.sh](https://bun.sh)
2. **Git for Windows**: ดาวน์โหลดและติดตั้งจาก [git-scm.com](https://git-scm.com)
3. **Radmin VPN**: เข้าเครือข่าย Radmin VPN วงเดียวกับ Owner และเปิดพอร์ตขาเข้าใน Windows Firewall สำหรับ TCP พอร์ต `3090` (หรืออนุญาต `bun.exe` ใน Firewall)
4. **Java** (ตรงรุ่น Minecraft Server ที่จะรัน เช่น Java 21+)

### 2.2 ดาวน์โหลด Dashboard ผ่าน Git และตั้งค่า `.env`

```powershell
git clone https://github.com/Purrfect-axf/Minecraft.git
cd Minecraft
```

สร้างไฟล์ `.env` ในโฟลเดอร์ `Minecraft` (ตัวอย่าง):

```env
PORT=3090
HOST=0.0.0.0
DASHBOARD_PASSWORD=รหัสผ่านสำหรับล็อกอินเครื่องนี้
MC_SERVERS_PATH=C:\MinecraftServer\Server
AUTO_UPDATE_ON_START=1
```

คำอธิบายค่าสำคัญ:
- `HOST=0.0.0.0` — เปิดรับการเชื่อมต่อจาก IP ของ Radmin VPN และ LAN (สำคัญ: ถ้าไม่ตั้งใน `.env` สคริปต์จะถามโหมดทุกครั้ง)
- `MC_SERVERS_PATH` — โฟลเดอร์เก็บเซิร์ฟเวอร์ Minecraft ในเครื่องเพื่อน
- `AUTO_UPDATE_ON_START=1` — ให้ `Start-Dashboard-v2.bat` ดึงอัปเดตจาก GitHub ให้อัตโนมัติทุกครั้งที่เปิดสคริปต์ (ตั้งเป็น `0` หากต้องการปิดชั่วคราว)

### 2.3 เปิดใช้งาน Dashboard และสร้าง Local Node Token
1. ดับเบิลคลิก **`Start-Dashboard-v2.bat`** (ครั้งแรกสคริปต์จะรัน `bun install` และ `bun run build` ให้อัตโนมัติ)
2. เปิดเบราว์เซอร์ไปที่ `http://localhost:3090` แล้วล็อกอินด้วยรหัส `DASHBOARD_PASSWORD` ที่ตั้งไว้
3. ไปที่ **ตั้งค่า → เครื่องลูก & รีโมต → หัวข้อ 1. เปิดรับการควบคุมจากเครื่องหลักอื่น**
4. กด **สร้าง Node Token** แล้วคัดลอก Token (แสดงเพียงครั้งเดียว) ส่งให้ Owner ผ่านช่องทางส่วนตัว

---

## ส่วนที่ 3: การเชิญเพื่อนอีกคนเข้าช่วยดูแล (Staff / RBAC)

หากต้องการให้เพื่อนคนอื่นเข้ามาช่วยดู/คุมเซิร์ฟเวอร์บน Dashboard เดียวกันโดยไม่ต้องใช้สิทธิ์ Owner:
1. ให้เพื่อนคนนั้นต่อ Radmin VPN วงเดียวกับเครื่องโฮสต์ Dashboard
2. Owner เข้าที่ **ตั้งค่า → สิทธิ์ผู้ใช้งาน (Staff) → เพิ่มผู้ใช้ Staff**
3. เลือก Role ตามหน้าที่:
   - `Admin` — จัดการเซิร์ฟเวอร์ ม็อด ไฟล์ Backup และเพิ่ม/ลด Staff ได้ (แต่จัดการเครื่องลูก/สั่ง Auto-Update ระบบไม่ได้)
   - `Moderator` — เปิด/ปิด/รีสตาร์ท ส่งคำสั่ง แชต จัดการผู้เล่น และโลกได้
   - `Viewer` — ดูสถานะ กราฟ Log และไฟล์แบบอ่านอย่างเดียว
4. ส่ง `URL (http://<IP Radmin VPN>:3090)` พร้อม Username/Password ให้เพื่อนล็อกอินใช้งานได้ทันที
