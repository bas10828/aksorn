# สำนักอักษร

เกมฝึกเขียนอักษรจีนบนมือถือ ลากนิ้วเขียนตามลำดับขีด มีพินอิน คำอ่านไทย ความหมายไทย ระบบสมาชิก และตารางอันดับ

## รัน
```
cp .env.example .env   # แก้ BASE_URL ให้ตรงโดเมน
docker compose up -d --build
```
เว็บอยู่ที่ http://127.0.0.1:8095 (ให้ Cloudflare Tunnel ชี้โดเมนมาที่พอร์ตนี้) ข้อมูลผู้เล่นอยู่ใน Docker volume `aksorn-data` (SQLite)

## ล็อกอินด้วย LINE / Google
ปุ่มจะขึ้นเองเมื่อใส่ค่าใน `.env` แล้ว `docker compose up -d`
- LINE: Callback URL = `${BASE_URL}/auth/line/callback`
- Google: Authorized redirect URI = `${BASE_URL}/auth/google/callback`

## สัญญาอนุญาตของส่วนที่ใช้
- Hanzi Writer 3.7.3 (MIT) ไฟล์ `public/hanzi-writer.min.js`
- ข้อมูลลำดับขีดจาก hanzi-writer-data 2.0.1 / Make Me A Hanzi ภายใต้ Arphic Public License (`public/ARPHICPL.txt`)
