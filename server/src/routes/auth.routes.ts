import { Router } from "express";

import { loginRateLimiter } from "../middleware/login-rate-limit.middleware.js";
import { login, register } from "../modules/auth/auth.controller.js";

const router = Router();

router.post("/register", register);
// Throttle repeated failed logins. Only this route is rate limited.
router.post("/login", loginRateLimiter.middleware, login);

export default router;
