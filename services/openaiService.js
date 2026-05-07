/**
 * services/openaiService.js
 *
 * Generates context-aware, human-like review replies using OpenAI's chat API.
 * Each outlet and rating gets a tailored prompt — no generic templates.
 */

'use strict';

const OpenAI = require('openai');
const env = require('../config/env');
const logger = require('../utils/logger');
const { withRetry } = require('../utils/retry');
const { sanitizeString } = require('../utils/validator');

const openai = new OpenAI({
  apiKey: env.openai.apiKey,
  baseURL: 'https://api.aicredits.in/v1',
});

// ─── Prompt Builder ───────────────────────────────────────────────────────────

/**
 * Build a context-aware prompt based on outlet, rating, and review text.
 * Positive (4-5) and escalation (1-3) prompts have different tones.
 *
 * @param {Object} params
 * @param {string} params.outletName
 * @param {number} params.rating
 * @param {string} params.reviewText
 * @param {'positive'|'negative'} params.type
 * @returns {string}
 */
function buildPrompt({ outletName, rating, reviewText, type }) {
  const stars = '⭐'.repeat(rating);

  if (type === 'positive') {
    return `You are the friendly and professional social media manager for "${outletName}".

A customer left this ${stars} review:
"${reviewText || '(No comment — just a star rating)'}"

Write a SHORT, warm, human-like public reply (10–20 words, max 2 sentences).

Rules:
- Sound genuinely grateful, not corporate or robotic
- Reference something specific from the review if possible, otherwise reference the outlet name or experience
- Do NOT start with "Thank you for your review" (too generic)
- Do NOT use exclamation points more than once
- Do NOT mention the star rating explicitly
- Vary your opening — no two replies should start the same way

Reply ONLY with the response text. No quotes, no labels, no explanations.`;
  }

  // Negative review — AI suggests a de-escalation response for the manager to review
  return `You are the customer relations advisor for "${outletName}".

A customer left this ${stars} review:
"${reviewText || '(No comment — just a low star rating)'}"

Write a SHORT, empathetic suggested reply (20–35 words) that a manager could post.

Rules:
- Acknowledge the issue without being defensive
- Apologize sincerely but briefly
- Invite the customer to reach out directly (no fake promises)
- Sound human and humble, not PR-scripted
- Do NOT offer specific compensation or discounts

Reply ONLY with the suggested response text. No quotes, no labels.`;
}

// ─── Main Function ────────────────────────────────────────────────────────────

/**
 * Generate an AI reply for a review.
 *
 * @param {Object} params
 * @param {string} params.outletName
 * @param {number} params.rating
 * @param {string} params.reviewText
 * @param {'positive'|'negative'} params.type
 * @returns {Promise<string>} - Generated reply text
 */
async function generateReply({ outletName, rating, reviewText, type }) {
  const safeOutletName = sanitizeString(outletName, 100);
  const safeReviewText = sanitizeString(reviewText, 2000);
  const prompt = buildPrompt({ outletName: safeOutletName, rating, reviewText: safeReviewText, type });

  const reply = await withRetry(
    async () => {
      const response = await openai.chat.completions.create({
        model: env.openai.model,
        max_tokens: env.openai.maxTokens,
        temperature: env.openai.temperature,
        messages: [
          {
            role: 'system',
            content:
              'You are an expert at writing short, authentic, context-aware customer review responses. You always follow the rules exactly and never add filler text.',
          },
          {
            role: 'user',
            content: prompt,
          },
        ],
      });

      console.log(JSON.stringify(response, null, 2));

      const text = response?.choices?.[0]?.message?.content?.trim();

      if (!text) {
        logger.error('[OpenAI] Invalid API response', {
          response: JSON.stringify(response).slice(0, 500),
        });

        throw new Error('AI provider returned empty response');
      }
      
      return text;
    },
    { retries: 3, baseDelayMs: 1000, label: 'OpenAI.generateReply' }
  );

  logger.debug('[OpenAI] Generated reply', {
    outletName: safeOutletName,
    rating,
    type,
    replyLength: reply.length,
  });

  return reply;
}

module.exports = { generateReply };
