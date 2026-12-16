import { GoogleGenerativeAI } from '@google/generative-ai';
import { z } from 'zod';
import type { ExtractedLinks } from '@/app/lib/resume-parser';

export const ResumeQuestionItemSchema = z.object({
  tag: z.string().min(1),
  topic: z.string().min(1),
  difficulty: z.enum(['Easy', 'Medium', 'Hard']),
  question: z.string().min(1),
  answer: z.string().min(1),
  claimSource: z.string().optional().default(''),
});

export const CandidateDetailsSchema = z.object({
  name: z.string().default('Candidate'),
  contact: z.string().default('Not specified'),
  headline: z.string().default('Not specified'),
  experienceYears: z.string().default('Not specified'),
  education: z.array(z.string()).default([]),
  certifications: z.array(z.string()).default([]),
  achievements: z.array(z.string()).default([]),
  probingAreas: z.array(z.string()).default([]),
});

export const AtsEvaluationSchema = z.object({
  overallScore: z.number().min(0).max(100),
  matchBand: z.enum(['Strong Match', 'Moderate Match', 'Needs Improvement']),
  components: z.object({
    exactSkillsMatch: z.number().min(0).max(50),
    semanticRelevance: z.number().min(0).max(20),
    experienceAlignment: z.number().min(0).max(15),
    resumeStructure: z.number().min(0).max(15),
  }),
  matchedSkills: z.array(z.string()),
  missingSkills: z.array(z.string()),
  summary: z.string(),
  resumeHighlights: z.object({
    projects: z.array(z.string()),
    skills: z.array(z.string()),
  }),
  candidateDetails: CandidateDetailsSchema,
  resumeQuestions: z.array(ResumeQuestionItemSchema),
  extractedLinks: z.object({
    githubRepos: z.array(z.string()),
    githubProfiles: z.array(z.string()),
  }),
});

export type AtsEvaluationResult = z.infer<typeof AtsEvaluationSchema>;

const GeminiRawAtsSchema = z.object({
  components: z.object({
    exactSkillsMatch: z.number().min(0).max(50),
    semanticRelevance: z.number().min(0).max(20),
    experienceAlignment: z.number().min(0).max(15),
    resumeStructure: z.number().min(0).max(15),
  }),
  matchedSkills: z.array(z.string()),
  missingSkills: z.array(z.string()),
  summary: z.string().min(1),
  resumeHighlights: z.object({
    projects: z.array(z.string()),
    skills: z.array(z.string()),
  }),
  candidateDetails: CandidateDetailsSchema.optional(),
  resumeQuestions: z.array(ResumeQuestionItemSchema).optional(),
});

function getGeminiApiKey(): string {
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!key) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add GEMINI_API_KEY to .env.local and restart the server.'
    );
  }
  return key;
}

function computeMatchBand(
  score: number
): 'Strong Match' | 'Moderate Match' | 'Needs Improvement' {
  if (score >= 75) return 'Strong Match';
  if (score >= 50) return 'Moderate Match';
  return 'Needs Improvement';
}

export async function evaluateResumeWithGemini(
  resumeText: string,
  jobDescription: string,
  extractedLinks: ExtractedLinks
): Promise<AtsEvaluationResult> {
  const apiKey = getGeminiApiKey();
  const genAI = new GoogleGenerativeAI(apiKey);
  const candidateModels = Array.from(
    new Set(
      [
        process.env.GEMINI_MODEL,
        'gemini-3.5-flash-lite',
        'gemini-3-flash-preview',
        'gemini-flash-latest',
        'gemini-2.5-flash-lite',
      ].filter((m): m is string => Boolean(m))
    )
  );

  const prompt = `You are an expert technical recruiter and ATS evaluator. Evaluate the candidate's resume against the provided job description.

Return ONLY valid JSON matching this exact schema (no markdown, no extra keys):
{
  "components": {
    "exactSkillsMatch": <integer or number 0 to 50>,
    "semanticRelevance": <integer or number 0 to 20>,
    "experienceAlignment": <integer or number 0 to 15>,
    "resumeStructure": <integer or number 0 to 15>
  },
  "matchedSkills": [<string>, ...],
  "missingSkills": [<string>, ...],
  "summary": "<concise 2-4 sentence evaluation>",
  "resumeHighlights": {
    "projects": [<short project title or summary from resume>, ...],
    "skills": [<notable technical skill from resume>, ...]
  },
  "candidateDetails": {
    "name": "<candidate full name or 'Candidate'>",
    "contact": "<email, phone, location if found, or 'Not specified'>",
    "headline": "<role/title + experience summary>",
    "experienceYears": "<estimated total years/level, e.g. '2+ years' or 'Fresher / Entry-level'>",
    "education": ["<degree, institution, year>", ...],
    "certifications": ["<certification or course>", ...],
    "achievements": ["<quantified impact, award, hackathon, or publication>", ...],
    "probingAreas": ["<vague claim, missing skill, or gap an interviewer should probe>", ...]
  },
  "resumeQuestions": [
    {
      "tag": "R1",
      "topic": "<short technical topic>",
      "difficulty": "Easy" | "Medium" | "Hard",
      "question": "<focused interview question verifying a specific resume project, skill, or gap>",
      "answer": "<2-3 sentence expected strong answer / what to listen for>",
      "claimSource": "<which resume project, skill, or gap this verifies>"
    }
  ]
}

Generate 4 to 5 diverse "resumeQuestions" covering the candidate's projects, claimed skills, and missing/probing areas.

Scoring Rubric:
- exactSkillsMatch (0-50): Direct overlap of required technologies, languages, frameworks, and tools.
- semanticRelevance (0-20): Related/transferable domain concepts and adjacent tech stack alignment.
- experienceAlignment (0-15): Seniority, years/depth of experience, and role responsibilities match.
- resumeStructure (0-15): Clarity, measurable impact, organization, and completeness.

JOB DESCRIPTION:
${jobDescription.slice(0, 8000)}

RESUME TEXT:
${resumeText.slice(0, 16000)}`;

  let rawText = '';
  let lastErr: unknown;

  for (const modelName of candidateModels) {
    try {
      const model = genAI.getGenerativeModel({
        model: modelName,
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.2,
        },
      });
      const result = await model.generateContent(prompt);
      rawText = result.response.text().trim();
      if (rawText) break;
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : '';
      const isRetryable =
        msg.includes('503') ||
        msg.includes('429') ||
        msg.includes('404') ||
        msg.toLowerCase().includes('high demand') ||
        msg.toLowerCase().includes('unavailable');
      if (!isRetryable) {
        throw err;
      }
    }
  }

  if (!rawText) {
    if (lastErr instanceof Error) throw lastErr;
    throw new Error('Gemini returned an empty ATS evaluation response.');
  }

  const cleanedJson = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(cleanedJson);
  } catch {
    throw new Error('Gemini returned invalid JSON for ATS evaluation.');
  }

  const validatedRaw = GeminiRawAtsSchema.parse(parsedJson);

  const exactSkillsMatch = Math.round(validatedRaw.components.exactSkillsMatch);
  const semanticRelevance = Math.round(validatedRaw.components.semanticRelevance);
  const experienceAlignment = Math.round(validatedRaw.components.experienceAlignment);
  const resumeStructure = Math.round(validatedRaw.components.resumeStructure);

  const overallScore = Math.min(
    100,
    Math.max(
      0,
      exactSkillsMatch + semanticRelevance + experienceAlignment + resumeStructure
    )
  );

  return AtsEvaluationSchema.parse({
    overallScore,
    matchBand: computeMatchBand(overallScore),
    components: {
      exactSkillsMatch,
      semanticRelevance,
      experienceAlignment,
      resumeStructure,
    },
    matchedSkills: validatedRaw.matchedSkills,
    missingSkills: validatedRaw.missingSkills,
    summary: validatedRaw.summary,
    resumeHighlights: validatedRaw.resumeHighlights,
    candidateDetails: validatedRaw.candidateDetails ?? {
      name: 'Candidate',
      contact: 'Not specified',
      headline: 'Not specified',
      experienceYears: 'Not specified',
      education: [],
      certifications: [],
      achievements: [],
      probingAreas: [],
    },
    resumeQuestions: validatedRaw.resumeQuestions ?? [],
    extractedLinks,
  });
}
