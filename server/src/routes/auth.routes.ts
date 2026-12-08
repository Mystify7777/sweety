import { Router } from "express";

import { requireAuth } from "../middleware/auth.middleware.js";
import { loginRateLimiter } from "../middleware/login-rate-limit.middleware.js";
import { login, logout, register } from "../modules/auth/auth.controller.js";

const router = Router();

router.post("/register", register);
// Throttle repeated failed logins. Only this route is rate limited.
router.post("/login", loginRateLimiter.middleware, login);
// Revokes the token the request is authenticated with.
router.post("/logout", requireAuth, logout);

export default router;
