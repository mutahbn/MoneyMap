const express = require("express");
const cors = require("cors");
const path = require("path");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const { Pool } = require("pg");
const { z } = require("zod");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const PORT = Number(process.env.PORT || 4000);
const JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
const DATABASE_URL = process.env.DATABASE_URL;
const ACCESS_TOKEN_TTL = process.env.ACCESS_TOKEN_TTL || "15m";
const REFRESH_TOKEN_DAYS = Number(process.env.REFRESH_TOKEN_DAYS || 30);
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || "";
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";
const WEB_DIR = path.join(__dirname, "..", "www");

if (!DATABASE_URL) {
  throw new Error("DATABASE_URL is required. Use Postgres/Supabase connection string.");
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: process.env.DB_SSL === "false" ? false : { rejectUnauthorized: false }
});

const emailSchema = z.string().trim().email().transform((v) => v.toLowerCase());
const signUpSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: emailSchema,
  password: z.string().min(8).max(128)
});
const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(8).max(128)
});
const refreshSchema = z.object({
  refreshToken: z.string().min(20)
});
const logoutSchema = refreshSchema;
const coachRequestSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  topic: z.string().trim().min(1).max(50).default("general")
});

const roleSchema = z.enum(["ai", "user"]);
const debtStrategySchema = z.enum(["avalanche", "snowball", "hybrid"]);
const routeSchema = z.enum(["onboard", "home", "spend", "subs", "goals", "debt", "hustle", "coach"]);
const coachActionTypeSchema = z.enum([
  "set_budget_limit",
  "add_income",
  "add_expense",
  "update_transaction",
  "delete_transaction",
  "create_goal",
  "contribute_goal",
  "start_challenge"
]);
const coachActionSchema = z.object({
  id: z.string().min(1).max(80),
  type: coachActionTypeSchema,
  label: z.string().min(1).max(200),
  payload: z.record(z.string(), z.any()),
  status: z.enum(["pending", "completed", "dismissed"])
});
const coachActionDraftSchema = z.object({
  shouldPropose: z.boolean(),
  type: coachActionTypeSchema.optional(),
  label: z.string().min(1).max(200).optional(),
  payload: z.record(z.string(), z.any()).optional()
});

const stateSchema = z.object({
  onboardingComplete: z.boolean(),
  profile: z.object({
    name: z.string().trim().min(1).max(80),
    personality: z.enum(["Saver", "Spender", "Avoider", "Optimizer"]),
    monthlyIncome: z.number().min(0).max(100000000),
    monthlyBudget: z.number().min(0).max(100000000)
  }),
  goals: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        name: z.string().min(1).max(120),
        emoji: z.string().min(1).max(8),
        target: z.number().min(0).max(100000000),
        saved: z.number().min(0).max(100000000)
      })
    )
    .max(500),
  transactions: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        merchant: z.string().min(1).max(140),
        category: z.string().min(1).max(80),
        amount: z.number().min(-100000000).max(100000000),
        icon: z.string().min(1).max(8)
      })
    )
    .max(20000),
  subscriptions: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        name: z.string().min(1).max(120),
        monthlyCost: z.number().min(0).max(1000000),
        status: z.enum(["active", "paused"]),
        usedDaysAgo: z.number().int().min(0).max(36500)
      })
    )
    .max(2000),
  debts: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        name: z.string().min(1).max(120),
        apr: z.number().min(0).max(1000),
        balance: z.number().min(0).max(100000000),
        minPayment: z.number().min(0).max(100000000)
      })
    )
    .max(2000),
  hustle: z.object({
    monthlyIncome: z.number().min(0).max(100000000),
    hours: z.number().min(0).max(1000000),
    streams: z
      .array(
        z.object({
          id: z.string().min(1).max(80),
          name: z.string().min(1).max(140),
          platform: z.string().min(1).max(120),
          income: z.number().min(0).max(100000000),
          hours: z.number().min(0).max(1000000)
        })
      )
      .max(5000)
  }),
  streak: z.object({
    current: z.number().int().min(0).max(36500),
    best: z.number().int().min(0).max(36500)
  }),
  coach: z.object({
    messages: z
      .array(
        z.object({
          id: z.string().min(1).max(80),
          role: roleSchema,
          text: z.string().min(1).max(4000)
        })
      )
      .max(10000),
    actionQueue: z.array(coachActionSchema).max(200)
  }),
  debtExtraPayment: z.number().min(0).max(10000000),
  debtStrategy: debtStrategySchema,
  route: routeSchema
});

function hashRefreshToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function newUserState(name) {
  const safeName = String(name || "there").trim() || "there";
  return {
    onboardingComplete: false,
    profile: {
      name: safeName,
      personality: "Optimizer",
      monthlyIncome: 0,
      monthlyBudget: 0
    },
    goals: [],
    transactions: [],
    subscriptions: [],
    debts: [],
    hustle: { monthlyIncome: 0, hours: 0, streams: [] },
    streak: { current: 0, best: 0 },
    coach: {
      messages: [
        {
          id: "m1",
          role: "ai",
          text: `Hi ${safeName}! Complete onboarding to personalise your coach, then we will build your dashboard together.`
        }
      ],
      actionQueue: []
    },
    debtExtraPayment: 0,
    debtStrategy: "avalanche",
    route: "onboard"
  };
}

function createAccessToken(user) {
  return jwt.sign(
    {
      userId: user.id,
      email: user.email,
      name: user.name
    },
    JWT_SECRET,
    { expiresIn: ACCESS_TOKEN_TTL }
  );
}

async function issueSession(client, user) {
  const accessToken = createAccessToken(user);
  const refreshToken = crypto.randomUUID() + "." + crypto.randomBytes(24).toString("hex");
  const refreshTokenHash = hashRefreshToken(refreshToken);
  const refreshTokenExpiresAt = new Date(Date.now() + REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000);

  await client.query(
    `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [crypto.randomUUID(), user.id, refreshTokenHash, refreshTokenExpiresAt]
  );

  return {
    accessToken,
    refreshToken,
    userId: user.id,
    email: user.email,
    name: user.name,
    tokenType: "Bearer",
    expiresIn: ACCESS_TOKEN_TTL
  };
}

function parseBody(schema, value) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const pathText = issue?.path?.length ? ` at ${issue.path.join(".")}` : "";
    throw new Error(`Invalid request body${pathText}: ${issue?.message || "validation failed"}`);
  }
  return parsed.data;
}

function parseState(value) {
  const parsed = stateSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const pathText = issue?.path?.length ? ` at ${issue.path.join(".")}` : "";
    throw new Error(`Invalid app state${pathText}: ${issue?.message || "validation failed"}`);
  }
  return parsed.data;
}

async function initializeDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS user_states (
      user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      state_json JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS coach_threads (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      topic TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, topic)
    );

    CREATE TABLE IF NOT EXISTS coach_messages (
      id UUID PRIMARY KEY,
      thread_id UUID NOT NULL REFERENCES coach_threads(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('user', 'ai')),
      content TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

async function getUserByEmail(client, email) {
  const result = await client.query(`SELECT id, name, email, password_hash FROM users WHERE email = $1`, [email]);
  return result.rows[0] || null;
}

async function getUserById(client, userId) {
  const result = await client.query(`SELECT id, name, email, password_hash FROM users WHERE id = $1`, [userId]);
  return result.rows[0] || null;
}

async function readStateForUser(client, user) {
  const result = await client.query(`SELECT state_json FROM user_states WHERE user_id = $1`, [user.id]);
  if (!result.rows[0]) {
    const initial = newUserState(user.name);
    await client.query(
      `INSERT INTO user_states (user_id, state_json, updated_at) VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (user_id) DO UPDATE SET state_json = EXCLUDED.state_json, updated_at = NOW()`,
      [user.id, JSON.stringify(initial)]
    );
    return initial;
  }

  return parseState(result.rows[0].state_json);
}

async function writeStateForUser(client, userId, state) {
  await client.query(
    `INSERT INTO user_states (user_id, state_json, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (user_id) DO UPDATE SET state_json = EXCLUDED.state_json, updated_at = NOW()`,
    [userId, JSON.stringify(state)]
  );
}

async function getOrCreateCoachThread(client, userId, topic) {
  const existing = await client.query(
    `SELECT id FROM coach_threads WHERE user_id = $1 AND topic = $2 LIMIT 1`,
    [userId, topic]
  );
  if (existing.rows[0]) return existing.rows[0].id;

  const id = crypto.randomUUID();
  await client.query(
    `INSERT INTO coach_threads (id, user_id, topic) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, topic) DO NOTHING`,
    [id, userId, topic]
  );
  const row = await client.query(`SELECT id FROM coach_threads WHERE user_id = $1 AND topic = $2 LIMIT 1`, [userId, topic]);
  return row.rows[0].id;
}

async function insertCoachMessage(client, threadId, role, content) {
  await client.query(
    `INSERT INTO coach_messages (id, thread_id, role, content) VALUES ($1, $2, $3, $4)`,
    [crypto.randomUUID(), threadId, role, content]
  );
}

async function listCoachMessages(client, threadId, limit = 30) {
  const result = await client.query(
    `SELECT id, role, content, created_at FROM coach_messages
     WHERE thread_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [threadId, limit]
  );
  return result.rows.reverse();
}

function summarizeState(state) {
  const totalSpend = state.transactions
    .filter((t) => t.amount < 0)
    .reduce((sum, t) => sum + Math.abs(t.amount), 0);
  const totalIncome = state.transactions
    .filter((t) => t.amount > 0)
    .reduce((sum, t) => sum + t.amount, 0);
  const debtTotal = state.debts.reduce((sum, d) => sum + d.balance, 0);
  const goalSaved = state.goals.reduce((sum, g) => sum + g.saved, 0);
  const goalTarget = state.goals.reduce((sum, g) => sum + g.target, 0);
  const subs = state.subscriptions
    .filter((s) => s.status === "active")
    .reduce((sum, s) => sum + s.monthlyCost, 0);

  return {
    personality: state.profile.personality,
    monthlyIncome: state.profile.monthlyIncome,
    monthlyBudget: state.profile.monthlyBudget,
    totalIncome,
    totalSpend,
    netCashFlow: totalIncome - totalSpend,
    debtTotal,
    goalsCount: state.goals.length,
    goalSaved,
    goalTarget,
    activeSubscriptionMonthly: subs,
    streak: state.streak.current
  };
}

function buildCoachSystemPrompt(user, state) {
  const summary = summarizeState(state);
  return `
You are MoneyMap AI Coach for ${user.name}. Provide concise, practical personal finance coaching.
Tone should match personality type: ${summary.personality}.
Rules:
- Be supportive and specific.
- Give 1-3 concrete next actions.
- Never promise guaranteed returns.
- This is coaching, not regulated financial advice.
- Keep responses under 180 words unless user asks for detail.

Financial snapshot:
${JSON.stringify(summary, null, 2)}

Full app state JSON (transactions, income, goals, debts, subscriptions, streak, profile):
${JSON.stringify(state)}
`;
}

function fallbackCoachReply(message, state) {
  const lower = message.toLowerCase();
  const spend = state.transactions.filter((t) => t.amount < 0).reduce((s, t) => s + Math.abs(t.amount), 0);
  const income = state.transactions.filter((t) => t.amount > 0).reduce((s, t) => s + t.amount, 0);
  if (lower.includes("save")) {
    return `Quick plan: cap this week's variable spending by $20/day, move a small fixed amount to your top goal today, and track one no-spend day this week.`;
  }
  if (lower.includes("debt")) {
    return `Start with your highest APR debt first, keep minimums on others, and add any extra cash this week to that top APR account.`;
  }
  return `You are currently at $${(income - spend).toFixed(2)} net cash flow from tracked entries. A strong next step is to log every purchase for 3 days and set one category cap before weekend spending starts.`;
}

function parseFirstCurrency(text) {
  const m = String(text).match(/\$?\s*(\d+(?:\.\d{1,2})?)/);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) ? v : null;
}

function inferCategoryFromMerchant(name) {
  const text = String(name || "").toLowerCase();
  if (/(uber|lyft|taxi|metro|bus|train|transport)/.test(text)) return "Transport";
  if (/(netflix|spotify|subscription|prime|hulu|disney)/.test(text)) return "Subscription";
  if (/(rent|landlord|mortgage|housing)/.test(text)) return "Housing";
  if (/(coffee|ice cream|restaurant|food|lunch|dinner|cafe|pizza)/.test(text)) return "Food";
  if (/(salary|gift|bonus|refund|income|paycheck|freelance)/.test(text)) return "Income";
  return "Other";
}

function extractSpendingMerchant(message) {
  const text = String(message || "");
  const m =
    text.match(/(?:spent|paid|bought|purchase(?:d)?)\s*\$?\s*\d+(?:\.\d{1,2})?\s*(?:on|for|at)\s+([a-z0-9 '&._-]+)/i) ||
    text.match(/(?:on|for|at)\s+([a-z0-9 '&._-]+)/i);
  if (!m) return null;
  return m[1].trim().replace(/[.!,?]+$/, "");
}

function findTransactionByMention(state, lowerMessage) {
  return (state.transactions || []).find((t) => lowerMessage.includes(String(t.merchant || "").toLowerCase()));
}

function buildActionProposal(message, state) {
  const lower = String(message || "").toLowerCase();
  const parsedAmount = parseFirstCurrency(message);
  const matchedTx = findTransactionByMention(state, lower);

  if (/(delete|remove|erase)\b/.test(lower) && matchedTx) {
    return {
      id: `a_${crypto.randomUUID()}`,
      type: "delete_transaction",
      label: `Delete transaction "${matchedTx.merchant}" (${matchedTx.amount < 0 ? "-" : "+"}$${Math.abs(
        matchedTx.amount
      ).toFixed(2)})`,
      payload: { transactionId: matchedTx.id },
      status: "pending"
    };
  }

  if (/(update|change|edit|correct|fix)\b/.test(lower) && matchedTx && parsedAmount !== null) {
    const inferredIncome = matchedTx.category === "Income" || /(income|gift|salary|bonus|received|earned)/.test(lower);
    return {
      id: `a_${crypto.randomUUID()}`,
      type: "update_transaction",
      label: `Update "${matchedTx.merchant}" to $${parsedAmount}`,
      payload: {
        transactionId: matchedTx.id,
        amount: parsedAmount,
        merchant: matchedTx.merchant,
        category: inferredIncome ? "Income" : matchedTx.category || inferCategoryFromMerchant(matchedTx.merchant)
      },
      status: "pending"
    };
  }

  if (/(spent|paid|bought|purchase|expense|cost me)\b/.test(lower) && parsedAmount !== null) {
    const merchant = extractSpendingMerchant(message) || "New Expense";
    const category = inferCategoryFromMerchant(merchant);
    return {
      id: `a_${crypto.randomUUID()}`,
      type: "add_expense",
      label: `Add expense: ${merchant} $${parsedAmount}`,
      payload: { merchant, amount: parsedAmount, category },
      status: "pending"
    };
  }

  if (lower.includes("budget") || lower.includes("cap") || lower.includes("limit")) {
    const amount = parsedAmount || Math.max(50, Math.round(state.profile.monthlyBudget * 0.9));
    return {
      id: `a_${crypto.randomUUID()}`,
      type: "set_budget_limit",
      label: `Set monthly budget limit to $${amount}`,
      payload: { amount },
      status: "pending"
    };
  }
  if (lower.includes("gift") || lower.includes("extra income") || lower.includes("bonus")) {
    const amount = parsedAmount || 50;
    return {
      id: `a_${crypto.randomUUID()}`,
      type: "add_income",
      label: `Log additional income of $${amount}`,
      payload: { amount, source: "Additional income" },
      status: "pending"
    };
  }
  if (/(income|salary|earned|received|paycheck|freelance)\b/.test(lower) && parsedAmount !== null) {
    return {
      id: `a_${crypto.randomUUID()}`,
      type: "add_income",
      label: `Add income of $${parsedAmount}`,
      payload: { amount: parsedAmount, source: "Income update" },
      status: "pending"
    };
  }
  if (lower.includes("goal") || lower.includes("save for")) {
    const amount = parsedAmount || 500;
    return {
      id: `a_${crypto.randomUUID()}`,
      type: "create_goal",
      label: `Create a new savings goal ($${amount} target)`,
      payload: { name: "New Savings Goal", target: amount, emoji: "🎯" },
      status: "pending"
    };
  }
  if (/(move|transfer|contribute)\b/.test(lower) && lower.includes("goal") && parsedAmount !== null) {
    const topGoal = (state.goals || [])[0];
    if (topGoal) {
      return {
        id: `a_${crypto.randomUUID()}`,
        type: "contribute_goal",
        label: `Contribute $${parsedAmount} to ${topGoal.name}`,
        payload: { goalId: topGoal.id, amount: parsedAmount },
        status: "pending"
      };
    }
  }
  if (lower.includes("challenge") || lower.includes("streak")) {
    return {
      id: `a_${crypto.randomUUID()}`,
      type: "start_challenge",
      label: "Start a 7-day no-spend challenge",
      payload: { challenge: "7-day no-spend" },
      status: "pending"
    };
  }
  return null;
}

function writeStreamLine(res, payload) {
  res.write(`${JSON.stringify(payload)}\n`);
}

async function inferActionViaModel(message, state) {
  if (!OPENAI_API_KEY) return null;
  const prompt = `
You are an action planner for a personal finance app.
Return ONLY JSON using this schema:
{
  "shouldPropose": boolean,
  "type": "set_budget_limit" | "add_income" | "add_expense" | "update_transaction" | "delete_transaction" | "create_goal" | "contribute_goal" | "start_challenge",
  "label": string,
  "payload": object
}

Rules:
- If no clear app action is requested, return {"shouldPropose": false}.
- Prefer precise transaction updates when the user references an existing merchant.
- For add_expense payload: { merchant, amount, category }
- For add_income payload: { amount, source }
- For update_transaction payload: { transactionId, amount?, merchant?, category? }
- For delete_transaction payload: { transactionId }
- For set_budget_limit payload: { amount }
- For create_goal payload: { name, target, emoji }
- For contribute_goal payload: { goalId, amount }
- For start_challenge payload: { challenge }

User message:
${message}

Current app state JSON:
${JSON.stringify(state)}
`;

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${OPENAI_API_KEY}`
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You extract a single actionable app operation from user intent. Output valid JSON only and nothing else."
        },
        { role: "user", content: prompt }
      ]
    })
  });
  if (!response.ok) {
    throw new Error(`Action planner failed (${response.status})`);
  }
  const payload = await response.json();
  const raw = payload?.choices?.[0]?.message?.content || "{}";
  const parsed = coachActionDraftSchema.safeParse(JSON.parse(raw));
  if (!parsed.success || !parsed.data.shouldPropose || !parsed.data.type || !parsed.data.label) return null;
  return {
    id: `a_${crypto.randomUUID()}`,
    type: parsed.data.type,
    label: parsed.data.label,
    payload: parsed.data.payload || {},
    status: "pending"
  };
}

function authRequired(req, res, next) {
  const authHeader = req.get("authorization") || "";
  const accessToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!accessToken) {
    return res.status(401).json({ error: "Missing bearer token." });
  }

  try {
    req.session = jwt.verify(accessToken, JWT_SECRET);
    return next();
  } catch {
    return res.status(401).json({ error: "Invalid or expired token." });
  }
}

async function main() {
  await initializeDb();
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: "2mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, service: "moneymap-backend", timestamp: Date.now() });
  });

  app.post("/api/auth/signup", async (req, res) => {
    const client = await pool.connect();
    try {
      const { name, email, password } = parseBody(signUpSchema, req.body);
      await client.query("BEGIN");

      const existing = await getUserByEmail(client, email);
      if (existing) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "That email is already registered. Log in instead." });
      }

      const user = {
        id: crypto.randomUUID(),
        name,
        email,
        passwordHash: await bcrypt.hash(password, 10)
      };
      await client.query(
        `INSERT INTO users (id, name, email, password_hash) VALUES ($1, $2, $3, $4)`,
        [user.id, user.name, user.email, user.passwordHash]
      );
      const initialState = newUserState(name);
      await writeStateForUser(client, user.id, initialState);
      const session = await issueSession(client, user);

      await client.query("COMMIT");
      return res.status(201).json({
        session,
        state: initialState
      });
    } catch (err) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: err.message || "Signup failed." });
    } finally {
      client.release();
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    const client = await pool.connect();
    try {
      const { email, password } = parseBody(loginSchema, req.body);
      await client.query("BEGIN");

      const user = await getUserByEmail(client, email);
      if (!user) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "No account with that email. Create an account first." });
      }
      const ok = await bcrypt.compare(password, user.password_hash);
      if (!ok) {
        await client.query("ROLLBACK");
        return res.status(401).json({ error: "Incorrect password. Try again." });
      }

      const normalizedUser = { id: user.id, name: user.name, email: user.email };
      const state = await readStateForUser(client, normalizedUser);
      const session = await issueSession(client, normalizedUser);

      await client.query("COMMIT");
      return res.json({
        session,
        state
      });
    } catch (err) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: err.message || "Login failed." });
    } finally {
      client.release();
    }
  });

  app.post("/api/auth/refresh", async (req, res) => {
    const client = await pool.connect();
    try {
      const { refreshToken } = parseBody(refreshSchema, req.body);
      await client.query("BEGIN");
      const tokenHash = hashRefreshToken(refreshToken);

      const tokenResult = await client.query(
        `SELECT id, user_id, expires_at, revoked_at FROM refresh_tokens WHERE token_hash = $1`,
        [tokenHash]
      );
      const tokenRow = tokenResult.rows[0];
      if (!tokenRow || tokenRow.revoked_at || new Date(tokenRow.expires_at).getTime() <= Date.now()) {
        await client.query("ROLLBACK");
        return res.status(401).json({ error: "Refresh token is invalid or expired." });
      }

      const user = await getUserById(client, tokenRow.user_id);
      if (!user) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "User not found." });
      }

      await client.query(`UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = $1`, [tokenRow.id]);
      const session = await issueSession(client, { id: user.id, name: user.name, email: user.email });

      await client.query("COMMIT");
      return res.json({ session });
    } catch (err) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: err.message || "Refresh failed." });
    } finally {
      client.release();
    }
  });

  app.post("/api/auth/logout", async (req, res) => {
    const client = await pool.connect();
    try {
      const { refreshToken } = parseBody(logoutSchema, req.body);
      const tokenHash = hashRefreshToken(refreshToken);
      await client.query(`UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = $1`, [tokenHash]);
      return res.json({ ok: true });
    } catch (err) {
      return res.status(400).json({ error: err.message || "Logout failed." });
    } finally {
      client.release();
    }
  });

  app.get("/api/state", authRequired, async (req, res) => {
    const client = await pool.connect();
    try {
      const user = await getUserById(client, req.session.userId);
      if (!user) return res.status(404).json({ error: "User not found." });
      const state = await readStateForUser(client, { id: user.id, name: user.name, email: user.email });
      res.json({ state });
    } catch (err) {
      res.status(400).json({ error: err.message || "Could not load state." });
    } finally {
      client.release();
    }
  });

  app.put("/api/state", authRequired, async (req, res) => {
    const client = await pool.connect();
    try {
      const user = await getUserById(client, req.session.userId);
      if (!user) return res.status(404).json({ error: "User not found." });

      const parsedState = parseState(req.body?.state);
      await writeStateForUser(client, user.id, parsedState);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message || "Could not save state." });
    } finally {
      client.release();
    }
  });

  app.get("/api/coach/messages", authRequired, async (req, res) => {
    const client = await pool.connect();
    try {
      const topic = String(req.query.topic || "general").trim() || "general";
      const user = await getUserById(client, req.session.userId);
      if (!user) return res.status(404).json({ error: "User not found." });
      const threadId = await getOrCreateCoachThread(client, user.id, topic);
      const rows = await listCoachMessages(client, threadId, 50);
      const messages = rows.map((r) => ({
        id: r.id,
        role: r.role,
        text: r.content
      }));
      res.json({ messages });
    } catch (err) {
      res.status(400).json({ error: err.message || "Could not fetch coach history." });
    } finally {
      client.release();
    }
  });

  app.post("/api/coach/stream", authRequired, async (req, res) => {
    const client = await pool.connect();
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    try {
      const { message, topic } = parseBody(coachRequestSchema, req.body);
      await client.query("BEGIN");
      const user = await getUserById(client, req.session.userId);
      if (!user) {
        await client.query("ROLLBACK");
        writeStreamLine(res, { type: "error", error: "User not found." });
        return res.end();
      }
      const normalizedUser = { id: user.id, name: user.name, email: user.email };
      const state = await readStateForUser(client, normalizedUser);
      const threadId = await getOrCreateCoachThread(client, user.id, topic);
      await insertCoachMessage(client, threadId, "user", message);
      const history = await listCoachMessages(client, threadId, 24);
      await client.query("COMMIT");

      let assistantText = "";

      if (!OPENAI_API_KEY) {
        const fallback = fallbackCoachReply(message, state);
        for (const chunk of fallback.match(/.{1,18}/g) || []) {
          assistantText += chunk;
          writeStreamLine(res, { type: "token", text: chunk });
          await new Promise((r) => setTimeout(r, 30));
        }
      } else {
        try {
          const historyForModel = history.map((m) => ({
            role: m.role === "ai" ? "assistant" : "user",
            content: m.content
          }));
          const llmResponse = await fetch("https://api.openai.com/v1/chat/completions", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${OPENAI_API_KEY}`
            },
            body: JSON.stringify({
              model: OPENAI_MODEL,
              stream: true,
              messages: [{ role: "system", content: buildCoachSystemPrompt(normalizedUser, state) }, ...historyForModel],
              temperature: 0.5
            })
          });
          if (!llmResponse.ok || !llmResponse.body) {
            const text = await llmResponse.text().catch(() => "");
            throw new Error(`LLM request failed (${llmResponse.status}) ${text}`.trim());
          }

          const reader = llmResponse.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() || "";
            for (const lineRaw of lines) {
              const line = lineRaw.trim();
              if (!line || !line.startsWith("data:")) continue;
              const data = line.slice(5).trim();
              if (data === "[DONE]") continue;
              let payload = null;
              try {
                payload = JSON.parse(data);
              } catch {
                continue;
              }
              const token = payload?.choices?.[0]?.delta?.content || "";
              if (!token) continue;
              assistantText += token;
              writeStreamLine(res, { type: "token", text: token });
            }
          }
        } catch {
          const fallback = fallbackCoachReply(message, state);
          for (const chunk of fallback.match(/.{1,18}/g) || []) {
            assistantText += chunk;
            writeStreamLine(res, { type: "token", text: chunk });
            await new Promise((r) => setTimeout(r, 30));
          }
        }
      }

      const finalText = assistantText.trim() || "I am here to help you coach your budget and goals.";
      let proposedAction = null;
      try {
        proposedAction = await inferActionViaModel(message, state);
      } catch {
        // Fall back below when planner call fails.
      }
      if (!proposedAction) {
        proposedAction = buildActionProposal(message, state);
      }
      if (proposedAction) {
        writeStreamLine(res, { type: "action_proposal", action: proposedAction });
      }
      await insertCoachMessage(client, threadId, "ai", finalText);
      writeStreamLine(res, {
        type: "done",
        message: {
          id: crypto.randomUUID(),
          role: "ai",
          text: finalText
        }
      });
      res.end();
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // ignore nested rollback failure
      }
      writeStreamLine(res, { type: "error", error: err.message || "Coach stream failed." });
      res.end();
    } finally {
      client.release();
    }
  });

  app.use("/app", express.static(WEB_DIR));
  app.get("/", (_req, res) => {
    res.redirect("/app");
  });

  app.listen(PORT, "0.0.0.0", () => {
    // eslint-disable-next-line no-console
    console.log(`MoneyMap backend running on http://0.0.0.0:${PORT} (localhost:${PORT})`);
  });
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
