import express from 'express';
import OpenAI from 'openai';

const port = Number(process.env.PORT ?? 8787);
const primaryModel = process.env.OPENAI_MODEL ?? 'gpt-5-mini';
const fallbackModel = process.env.OPENAI_MODEL_FALLBACK ?? 'gpt-5';
const rateWindowMs = 60_000;
const maxRequestsPerWindow = 30;
const requestCounters = new Map();

const app = express();
app.use(express.json({ limit: '1mb' }));

function toSafeInt(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function checkRateLimit(ip) {
  const now = Date.now();
  const windowStart = now - rateWindowMs;
  const history = requestCounters.get(ip) ?? [];
  const recent = history.filter((timestamp) => timestamp >= windowStart);

  if (recent.length >= maxRequestsPerWindow) {
    requestCounters.set(ip, recent);
    return false;
  }

  recent.push(now);
  requestCounters.set(ip, recent);
  return true;
}

function buildPrompt({ code, parseError, previousFailure }) {
  const previousFailureContext = previousFailure
    ? `\nPrevious attempt failed Mermaid validation:\n${previousFailure}`
    : '';

  return [
    'You fix Mermaid syntax errors with minimal edits and preserve semantics.',
    'Rules:',
    '- Keep node IDs and edge relationships unchanged unless syntax requires a tiny change.',
    '- Preserve labels and wording whenever possible.',
    '- Return only strict JSON with keys: fixedCode, changeSummary, confidence.',
    '- confidence must be a number between 0 and 1.',
    '',
    `Mermaid code:\n${code}`,
    '',
    `Parser/render error:\n${parseError}`,
    previousFailureContext,
  ].join('\n');
}

async function requestFix({ model, code, parseError, previousFailure }) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY is not set on the server.');
  }

  const client = new OpenAI({ apiKey });
  const prompt = buildPrompt({ code, parseError, previousFailure });

  const response = await client.responses.create({
    model,
    input: [
      {
        role: 'system',
        content: [
          {
            type: 'input_text',
            text: 'You are a precise Mermaid syntax fixer. Output JSON only.',
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: prompt,
          },
        ],
      },
    ],
    text: {
      format: {
        type: 'json_schema',
        name: 'mermaid_fix',
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['fixedCode', 'changeSummary', 'confidence'],
          properties: {
            fixedCode: { type: 'string' },
            changeSummary: { type: 'string' },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
          },
        },
      },
    },
  });

  const output = response.output_text;
  if (!output) {
    throw new Error('Model returned an empty response.');
  }

  const parsed = JSON.parse(output);
  const usage = {
    inputTokens: toSafeInt(response.usage?.input_tokens),
    outputTokens: toSafeInt(response.usage?.output_tokens),
    totalTokens: toSafeInt(response.usage?.total_tokens),
  };

  return {
    fixedCode: String(parsed.fixedCode ?? ''),
    changeSummary: String(parsed.changeSummary ?? ''),
    confidence:
      typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
        ? parsed.confidence
        : 0,
    usage,
  };
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, primaryModel, fallbackModel });
});

app.post('/api/fix-mermaid', async (req, res) => {
  const ip = req.ip ?? 'unknown';
  if (!checkRateLimit(ip)) {
    res.status(429).json({ error: 'Rate limit exceeded. Please wait and retry.' });
    return;
  }

  const { code, parseError, tier = 'primary', previousFailure = '' } = req.body ?? {};
  if (typeof code !== 'string' || typeof parseError !== 'string') {
    res.status(400).json({ error: 'code and parseError must be strings.' });
    return;
  }

  const model = tier === 'fallback' ? fallbackModel : primaryModel;

  try {
    const result = await requestFix({
      model,
      code,
      parseError,
      previousFailure: typeof previousFailure === 'string' ? previousFailure : '',
    });

    res.json({
      ...result,
      model,
      tier,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

app.listen(port, () => {
  console.log(`AI fix API listening on http://localhost:${port}`);
});
