# Ticket2Grow POS SaaS — Complete Hosting, Database & Deployment Guide

This guide explains **what hosting to buy**, **how to set up MySQL**, **how to connect your domain & SSL**, and **how to deploy and run the POS application in production** step by step.

---

## 1. System Requirements (What You Are Hosting)

Your application is built with:
- **Frontend & Backend:** Next.js `16.3.5` (Node.js `20+` LTS required)
- **ORM:** Prisma `6.4.1`
- **Database:** MySQL `8.0+` or MariaDB `10.6+`

> **Important:** Standard shared cPanel PHP hosting is **not** recommended because Next.js + Prisma needs persistent Node.js processes and good RAM. Choose one of the two options below.

---

## 2. Choosing & Buying Hosting

### Option A: Ubuntu VPS (Recommended — Best Performance & Control)
Buy an **Ubuntu 22.04 LTS or 24.04 LTS VPS** (minimum **2 vCPU, 2–4 GB RAM, 40 GB SSD**):
- **Providers:** Hostinger KVM VPS, DigitalOcean Droplet, Vultr, Contabo, or AWS Lightsail
- **Why this is best:** You host both the Next.js app and MySQL on the same fast server with zero serverless cold starts and zero connection-limit issues.

### Option B: Vercel + Managed MySQL (Serverless)
- **App Hosting:** Vercel (connect your GitHub repo)
- **Database Hosting:** Aiven for MySQL, Railway MySQL, or Hostinger/DigitalOcean Managed MySQL
- **Note:** Make sure your MySQL host allows external connections and includes SSL parameters in `DATABASE_URL` if required.

---

## 3. Domain & DNS Setup

1. Buy your domain (e.g., `yourposdomain.com`) from Namecheap, Cloudflare, GoDaddy, or Hostinger.
2. Open your domain's **DNS Management** and add:
   - **If using a VPS (Option A):**
     - `A` record: Host `@` → Value `YOUR_VPS_PUBLIC_IP`
     - `A` record: Host `www` → Value `YOUR_VPS_PUBLIC_IP`
   - **If using Vercel (Option B):**
     - Follow Vercel → Project → Settings → Domains to add the `A` and `CNAME` records shown there.

---

## 4. Step-by-Step VPS Setup (Option A — Ubuntu 22.04 / 24.04)

Connect to your VPS via SSH:
```bash
ssh root@YOUR_VPS_PUBLIC_IP
```

### Step 4.1: Update Server & Install Node.js 20 LTS
```bash
sudo apt update && sudo apt upgrade -y
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs git nginx
node -v   # Should be v20.x
npm -v
```

### Step 4.2: Install PM2 (Process Manager)
PM2 keeps your Next.js app running 24/7 and restarts it automatically if the server reboots.
```bash
sudo npm install -g pm2
```

### Step 4.3: Install & Configure MySQL Database
```bash
sudo apt install -y mysql-server
sudo systemctl enable mysql
sudo systemctl start mysql
```

Create the production database and a dedicated user (replace `STRONG_DB_PASSWORD` with a strong password):
```bash
sudo mysql
```
Inside the MySQL prompt, run:
```sql
CREATE DATABASE pos_db CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'pos_user'@'localhost' IDENTIFIED BY 'STRONG_DB_PASSWORD';
GRANT ALL PRIVILEGES ON pos_db.* TO 'pos_user'@'localhost';
FLUSH PRIVILEGES;
EXIT;
```

---

## 5. Upload Project & Configure Environment (`.env`)

### Step 5.1: Upload Your Code
Clone from GitHub (recommended) or upload via SFTP/FileZilla to `/var/www/pos`:
```bash
sudo mkdir -p /var/www/pos
sudo chown -R $USER:$USER /var/www/pos
cd /var/www/pos
git clone https://github.com/YOUR_USERNAME/YOUR_REPO.git .
```
*(If uploading via SFTP, do **not** upload `node_modules` or `.next` — you will build them cleanly on the server.)*

### Step 5.2: Create the Production `.env` File
```bash
nano /var/www/pos/.env
```
Paste and update with your real values:
```env
# MySQL Database Connection
DATABASE_URL="mysql://pos_user:STRONG_DB_PASSWORD@localhost:3306/pos_db"

# Generate a random 64-char secret (run: openssl rand -hex 32)
AUTH_SECRET="REPLACE_WITH_RANDOM_64_CHAR_HEX_STRING"

# MUST use https:// in production (required for secure session cookies)
APP_URL="https://yourdomain.com"

# WhatsApp & Payment Settings (optional / update with your details)
WHATSAPP_SUPPORT_PHONE="94704022301"
WHATSAPP_API_URL=""
WHATSAPP_API_TOKEN=""
PAYHERE_MERCHANT_ID=""
PAYHERE_SECRET=""
```
Save and exit (`Ctrl + O`, `Enter`, `Ctrl + X`).

> **Important:** `APP_URL` **must** start with `https://` in production so HTTP-only session cookies are marked `Secure` in `src/lib/auth.ts`.

---

## 6. Install Dependencies, Push Database Schema & Build

Run these commands inside `/var/www/pos`:
```bash
cd /var/www/pos

# 1. Install packages
npm install

# 2. Generate Prisma client & create tables in MySQL
npx prisma generate
npx prisma db push

# 3. Initialize subscription plans & Super Admin (ADMIN-0001) with zero mock data
node prisma/clean-db.js

# 4. Build the Next.js production bundle
npm run build
```

---

## 7. Start the App with PM2

```bash
cd /var/www/pos
pm2 start npm --name "pos-app" -- start
pm2 save
pm2 startup
```
*(Run the command printed by `pm2 startup` if prompted so PM2 auto-starts on server reboot.)*

Verify it is running locally on the server:
```bash
pm2 status
curl -I http://localhost:3000/login
```

---

## 8. Connect Domain with Nginx & Free HTTPS SSL

Create an Nginx config for your domain:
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
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }
}
```
Enable the site and reload Nginx:
```bash
sudo ln -s /etc/nginx/sites-available/pos /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
```

### Enable Free SSL (HTTPS) with Certbot
```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d yourdomain.com -d www.yourdomain.com
```
Certbot automatically configures HTTPS and auto-renewal.

### Configure Firewall (UFW)
```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw enable
```

---

## 9. If Using Option B (Vercel + Managed MySQL)

1. Provision a Managed MySQL database (e.g., Aiven / Railway) and copy its connection string.
2. Push your code to GitHub.
3. Import the repo in **Vercel**:
   - **Build Command:** `npx prisma generate && npm run build`
   - **Environment Variables:** Add all variables from Section 5.2 (`DATABASE_URL`, `AUTH_SECRET`, `APP_URL="https://yourdomain.com"`, etc.).
4. From your local machine (with `.env` temporarily pointing to the remote `DATABASE_URL` or via your DB provider's CLI), run:
   ```bash
   npx prisma db push
   node prisma/clean-db.js
   ```
5. Deploy in Vercel and connect your custom domain under **Settings → Domains**.

---

## 10. Post-Deployment Security & Maintenance Checklist

1. **Change the Default Super Admin Password Immediately:**
   - Visit `https://yourdomain.com/login`
   - Sign in with `ADMIN-0001` / `AdminPassword@123`
   - Change the password right away from `/change-password` (or update it in DB).
2. **Verify Core Flows Live:**
   - Create a test business in `/admin/businesses`
   - Test Owner & Cashier login, POS checkout, receipt printing, refunds, and `/reports`.
3. **Set Up Automated Daily MySQL Backups (VPS):**
   ```bash
   mkdir -p /var/backups/mysql
   crontab -e
   ```
   Add this line to back up `pos_db` every day at 2:00 AM:
   ```cron
   0 2 * * * mysqldump -u pos_user -p'STRONG_DB_PASSWORD' pos_db > /var/backups/mysql/pos_db_$(date +\%F).sql
   ```
4. **Updating the App Later:**
   ```bash
   cd /var/www/pos
   git pull
   npm install
   npx prisma generate
   npx prisma db push
   npm run build
   pm2 restart pos-app
   ```
