require("dotenv").config();
const bcrypt = require("bcryptjs");
const db = require("./db");

const name = process.env.ADMIN_NAME || "Admin";
const email = process.env.ADMIN_EMAIL || "admin@careersworldwide.in";
const password = process.env.ADMIN_PASSWORD || "ChangeMe123!";

const existing = db.prepare("SELECT id FROM admins WHERE email = ?").get(email);
if (existing) {
  console.log(`Admin already exists for ${email}. Skipping.`);
} else {
  const hash = bcrypt.hashSync(password, 10);
  db.prepare("INSERT INTO admins (name, email, password_hash) VALUES (?, ?, ?)").run(
    name,
    email,
    hash
  );
  console.log(`Admin created: ${email} / ${password}`);
  console.log("Log in at /admin-login.html and change this password immediately.");
}
