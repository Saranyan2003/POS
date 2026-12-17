# Hosting & Deployment Guide (Quick Steps)

## 1. What to Buy
- **Hosting:** Buy an **Ubuntu VPS** (2 GB+ RAM) from Hostinger, DigitalOcean, or Vultr *(shared cPanel hosting won't work for Next.js + MySQL)*.
- **Domain:** Buy any domain (e.g. `yourdomain.com`) and point its `A` record (`@` and `www`) to your VPS IP.

---

## 2. Install Server Tools (Run via SSH)
```bash
sudo apt update && sudo apt upgrade -y
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs git nginx mysql-server
sudo npm install -g pm2
```

---

## 3. Create MySQL Database
```bash
sudo mysql
```
Run inside MySQL (change `YOUR_DB_PASS`):
```sql
CREATE DATABASE pos_db;
CREATE USER 'pos_user'@'localhost' IDENTIFIED BY 'YOUR_DB_PASS';
GRANT ALL PRIVILEGES ON pos_db.* TO 'pos_user'@'localhost';
FLUSH PRIVILEGES;
EXIT;
```

---

## 4. Download Code & Add `.env`
```bash
sudo mkdir -p /var/www/pos && sudo chown -R $USER:$USER /var/www/pos
cd /var/www/pos
git clone https://github.com/Saranyan2003/POS.git .
nano .env
```
Paste this in `.env` (generate `AUTH_SECRET` with `openssl rand -hex 32`):
```env
DATABASE_URL="mysql://pos_user:YOUR_DB_PASS@localhost:3306/pos_db"
AUTH_SECRET="your-random-secret-here"
APP_URL="https://yourdomain.com"
WHATSAPP_SUPPORT_PHONE="94704022301"
```

---

## 5. Build & Start the App
```bash
npm install
npx prisma generate
npx prisma db push
node prisma/clean-db.js
npm run build

pm2 start npm --name "pos-app" -- start
pm2 save
pm2 startup
```

---

## 6. Connect Domain + Free HTTPS SSL
```bash
sudo nano /etc/nginx/sites-available/pos
```
Paste:
```nginx
server {
    listen 80;
    server_name yourdomain.com www.yourdomain.com;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```
Enable & add SSL:
```bash
sudo ln -s /etc/nginx/sites-available/pos /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx

sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d yourdomain.com -d www.yourdomain.com
```

---

## 7. Done! First Login
- Open `https://yourdomain.com/login`
- Login ID: `ADMIN-0001` | Password: `AdminPassword@123` *(change it right after logging in)*

**To update later:**
```bash
cd /var/www/pos && git pull && npm install && npx prisma generate && npx prisma db push && npm run build && pm2 restart pos-app
```

---

## 8. If Using Namecheap / Other cPanel Hosting

> **Note:** Basic shared cPanel plans sometimes fail during `npm run build` due to low RAM (1 GB limit). A VPS (steps above) or Namecheap **Stellar Business / VPS** with Node.js 20+ works much better.

If your cPanel has **Setup Node.js App** (Node 20+):

1. **Create MySQL DB:**
   - Go to **cPanel → MySQL Databases** → create database (e.g. `cpaneluser_posdb`) and user (`cpaneluser_posuser`), and grant **All Privileges**.
2. **Upload Files & `.env`:**
   - Upload project files (without `node_modules` and `.next`) to `/home/cpaneluser/pos`.
   - Create `.env` inside `/home/cpaneluser/pos`:
     ```env
     DATABASE_URL="mysql://cpaneluser_posuser:YOUR_DB_PASS@localhost:3306/cpaneluser_posdb"
     AUTH_SECRET="your-random-secret-here"
     APP_URL="https://yourdomain.com"
     WHATSAPP_SUPPORT_PHONE="94704022301"
     ```
3. **Create Node.js App:**
   - Go to **cPanel → Setup Node.js App → Create Application**:
     - **Node.js version:** `20.x`
     - **Application mode:** `Production`
     - **Application root:** `pos`
     - **Application URL:** `yourdomain.com`
     - **Startup file:** `node_modules/next/dist/bin/next` *(or run `npm start`)*
4. **Install & Build (in cPanel → Terminal):**
   ```bash
   cd ~/pos
   npm install
   npx prisma generate
   npx prisma db push
   node prisma/clean-db.js
   npm run build
   ```
   *(If `npm run build` fails with a memory error on shared cPanel, run `npm run build` on your PC and upload the `.next` folder to `~/pos/.next`.)*
5. **Restart & SSL:**
   - Click **Restart** in **Setup Node.js App**.
   - Go to **cPanel → SSL/TLS Status** and run **AutoSSL** for free HTTPS.

