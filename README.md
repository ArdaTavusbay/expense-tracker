# Expense Scanner — Deployment Guide

## What this is
A web app where users photograph a handwritten expense notebook and get a downloadable Excel/CSV file. Turkish handwriting is supported.

## Project structure
```
expense-scanner/
├── api/
│   └── scan.js          ← Backend (runs on Vercel, keeps API key secret)
├── public/
│   └── index.html       ← Frontend (what users see)
├── vercel.json          ← Vercel routing config
└── package.json
```

---

## Deploy to Vercel (free, ~5 minutes)

### Step 1 — Get an Anthropic API key
1. Go to https://console.anthropic.com
2. Sign up / log in
3. Click **API Keys** → **Create Key**
4. Copy the key (starts with `sk-ant-...`)
5. **Important:** Go to **Billing → Usage Limits** and set a monthly spend cap (e.g. $10) for safety

### Step 2 — Put the project on GitHub
1. Go to https://github.com and create a free account if you don't have one
2. Click **New repository** → name it `expense-scanner` → **Create**
3. Upload all the project files (drag & drop the folder contents)

### Step 3 — Deploy on Vercel
1. Go to https://vercel.com and sign up with your GitHub account
2. Click **Add New Project**
3. Select your `expense-scanner` repository → **Import**
4. Click **Deploy** (don't change any settings)

### Step 4 — Add your API key
1. In Vercel, go to your project → **Settings** → **Environment Variables**
2. Add:
   - **Name:** `ANTHROPIC_API_KEY`
   - **Value:** your key from Step 1
3. Click **Save**
4. Go to **Deployments** → click the three dots on the latest → **Redeploy**

### Done!
Vercel gives you a URL like `https://expense-scanner-abc.vercel.app` — share this with your users.

---

## Usage limits
- Each user can scan **20 photos per day** (resets at midnight)
- This is per IP address, so 5 users = effectively 100 scans/day total
- Your Anthropic spend cap is the hard safety net

## Estimated cost
- ~$0.004 per scan
- 5 users × 2 scans/day × 30 days = ~$1.20/month

## Updating the app
Push changes to GitHub → Vercel auto-deploys within ~1 minute.
