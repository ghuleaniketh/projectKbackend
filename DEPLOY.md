# CallSync Backend — Docker Deployment on AWS EC2

## Prerequisites

- An AWS EC2 instance running **Amazon Linux 2023** (or Ubuntu)
- Docker installed on the instance
- The project files (repo) on the instance
- A `.env` file with valid credentials pointing to your Supabase DB and Firebase project

---

## 1. Install Docker on Amazon Linux 2023

```bash
sudo dnf install docker -y
sudo systemctl enable --now docker
sudo usermod -aG docker ec2-user
```

Log out and back in for the group change to take effect, or run `newgrp docker`.

---

## 2. Get the code on the instance

### Option A — Git clone

```bash
git clone <your-repo-url> /home/ec2/app
cd /home/ec2/app
```

### Option B — SCP from local machine

```bash
# From your local machine
scp -r /path/to/backend ec2-user@<INSTANCE_IP>:/home/ec2/app
```

---

## 3. Set up the `.env` file

Never commit `.env` to git. Copy it securely:

```bash
# From your local machine
scp .env ec2-user@<INSTANCE_IP>:/home/ec2/app/.env
```

Make sure these are set correctly for production:
- `DATABASE_URL` / `DIRECT_URL` — Supabase connection strings
- `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` — Firebase Admin credentials
- `PORT` — defaults to 5000 if not set
- `FRONTEND_URL` — the **real deployed frontend domain**, not `localhost`

---

## 4. Build and run

```bash
cd /home/ec2/app
docker compose up -d --build
```

This builds the image and starts the container in detached mode.

### Useful commands

```bash
# View logs
docker compose logs -f

# Stop
docker compose down

# Restart after .env changes
docker compose down && docker compose up -d

# Rebuild after code changes
docker compose up -d --build
```

---

## 5. Open the port in EC2 Security Group

1. Go to **EC2 Console → Security Groups**
2. Find the security group attached to your instance
3. Add an **inbound rule**:
   - Type: **Custom TCP**
   - Port: **5000** (or whatever `PORT` is set to)
   - Source: `0.0.0.0/0` (public access) or a restricted CIDR

---

## 6. Verify it's running

```bash
curl http://localhost:5000/api/health
# → {"status":"ok"}

curl http://<INSTANCE_PUBLIC_IP>:5000/api/health
# → {"status":"ok"}
```

You should also be able to reach `http://<INSTANCE_PUBLIC_IP>:5000/api-docs` for the interactive Swagger UI.

---

## 7. Keeping the container updated

```bash
# Pull latest code (if using git)
git pull

# Rebuild and restart
docker compose up -d --build
```

---

## Notes

- The database (Supabase Postgres) is **external** — it is not containerized.
- The `.env` file is read at container runtime by Docker Compose — do not bake it into the image.
- For production, consider adding a reverse proxy (nginx on the host or as a sidecar container) for TLS termination and domain routing, but that is outside the current scope.
