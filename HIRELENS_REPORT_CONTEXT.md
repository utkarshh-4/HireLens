# HireLens — Project Report Context (Reference & Chapter 8 Excerpts)

## 1. Tech Stack & Exact Package Versions (from `package.json`)

### Runtime & Framework
- **Next.js:** `16.2.4` (App Router, `runtime = 'nodejs'` API routes)
- **React:** `19.2.4` (`react-dom`: `19.2.4`)
- **TypeScript:** `^5`
- **Tailwind CSS:** `^4` (`@tailwindcss/postcss`: `^4`, CSS-first `@theme inline` + `@custom-variant dark`)
- **ESLint:** `^9` (`eslint-config-next`: `16.2.4`)

### AI, Parsing & Validation
- **Google Gemini SDK:** `@google/generative-ai` `^0.24.1` (ATS resume evaluation)
- **Groq SDK:** `groq-sdk` `^1.1.2` (line-specific repository question generation)
- **Schema Validation:** `zod` `^4.4.2`
- **PDF Parsing & Annotation Extraction:** `unpdf` `^3.1.0`
- **DOCX Parsing & Hyperlink Extraction:** `mammoth` `^1.13.1`
- **HTTP Client:** `axios` `^1.16.0`

### Export & UI Utilities
- **PDF Scorecard Export:** `jspdf` `^4.2.1`, `jspdf-autotable` `^5.0.7`
- **Screenshot Capture:** `html2canvas` `^1.4.1`
- **Markdown Rendering:** `react-markdown` `^10.1.0`

---

## 2. Complete Folder Structure

```text
app/
├── favicon.ico
├── globals.css                    # Day/Night CSS variables & Tailwind v4 @theme inline tokens
├── layout.tsx                     # RootLayout, Geist fonts, no-flash theme init script
├── page.tsx                       # Main HireLens SPA (Resume+ATS, Manual Repo, Question Cards, Scorecard, Account, Admin)
├── api/
│   ├── admin/
│   │   ├── login/route.ts         # POST /api/admin/login
│   │   ├── logout/route.ts        # POST /api/admin/logout
│   │   └── session/route.ts       # GET /api/admin/session
│   ├── analyze/route.ts           # GET & POST /api/analyze (GitHub repo inspection + Question generation)
│   └── resume/
│       └── analyze/route.ts       # POST /api/resume/analyze (PDF/DOCX parsing + Gemini ATS scoring)
├── components/
│   ├── ResumeAnalyzer.tsx         # 3-step Resume Upload, ATS Dashboard, and Proof-of-Work Bridge
│   └── ThemeToggle.tsx            # Day/Night sun/moon toggle persisted in localStorage
└── lib/
    ├── admin-auth.ts              # HMAC-SHA256 signed HttpOnly admin cookie & timing-safe verification
    ├── gemini.ts                  # Groq LLM question generation + resumeContext cross-verification
    ├── github.ts                  # GitHub REST API client (contents, raw files, README, URL parsing)
    ├── resume-ats.ts              # Gemini ATS evaluation + strict Zod schema validation
    ├── resume-parser.ts           # PDF/DOCX text & embedded hyperlink extraction + GitHub link normalization
    └── utils.ts                   # smartTruncate, getFilePriority, extractLineNumber, formatDuration
```

---

## 3. API Endpoints & Request/Response Shapes

### `POST /api/resume/analyze`
- **Input:** `multipart/form-data` with `resume` (`.pdf` or `.docx`, max 5 MB) and `jobDescription` (non-empty string).
- **Success (`200`):**
  ```json
  {
    "overallScore": 82,
    "matchBand": "Strong Match",
    "components": {
      "exactSkillsMatch": 42,
      "semanticRelevance": 16,
      "experienceAlignment": 12,
      "resumeStructure": 12
    },
    "matchedSkills": ["TypeScript", "Next.js"],
    "missingSkills": ["Kubernetes"],
    "summary": "2-4 sentence AI evaluation...",
    "resumeHighlights": {
      "projects": ["HireLens AI Interview Copilot"],
      "skills": ["TypeScript", "React", "Node.js"]
    },
    "extractedLinks": {
      "githubRepos": ["https://github.com/owner/repo"],
      "githubProfiles": ["https://github.com/owner"]
    }
  }
  ```
- **Errors:** `400` (missing/invalid file, >5 MB, empty/scanned image-only PDF, empty JD), `500` (missing `GEMINI_API_KEY`), `502` (upstream Gemini/parse error).

### `POST /api/analyze` & `GET /api/analyze`
- **`GET /api/analyze` (`200`):** Diagnostic status `{ name, method, body, githubToken, groqKey, model }`.
- **`POST /api/analyze` Input:** `{ "repoUrl": "https://github.com/owner/repo", "resumeContext"?: { "matchedSkills": [], "missingSkills": [], "resumeHighlights": { "projects": [], "skills": [] } } }`
- **Success (`200`):** `{ success: true, repo, files: [{ fileName, questions, codeSnapshots }], readmeQuestions, genericQuestions, warnings, summary, timing }`.
- **Errors:** `400` (invalid URL), `404` (repo not found or private), `422` (no supported code files), `429` (GitHub rate limit), `500` (missing `GROQ_API_KEY`), `502` (generation failed).

### Admin Authentication Endpoints
- **`POST /api/admin/login`:** Input `{ username, password }` -> `200 { success: true, isAdmin: true }` (sets `HttpOnly` cookie `hirelens_admin_session`), `401` on invalid credentials, `500` if `ADMIN_PASSWORD` is unset.
- **`GET /api/admin/session`:** Returns `200 { isAdmin: boolean, configured: boolean }`.
- **`POST /api/admin/logout`:** Clears `hirelens_admin_session` cookie -> `200 { success: true, isAdmin: false }`.

---

## 4. Working User-Facing Features
1. **Day/Night Theme System:** Warm editorial Light mode and warm obsidian Dark mode with no-flash `localStorage` + `prefers-color-scheme` initialization.
2. **Resume + ATS Analyzer:** Drag-and-drop PDF/DOCX upload (max 5 MB), Target Job Description input with `"Load Sample JD"`, circular ATS score gauge (`/100`), 4 weighted component bars, Matched/Missing skills panels, and AI summary.
3. **Proof-of-Work GitHub Bridge:** Extracts GitHub URLs from both plain text and embedded clickable PDF/DOCX hyperlinks, normalizes repos/profiles, fetches public repos for profile-only resumes, and triggers one-click repo inspection.
4. **Context-Aware Question Cards:** Generates line-referenced Code Logic (`[C]`), Project Logic (`[P]`), Documentation (`[D]`), and Generic (`[G]`) questions—cross-verifying resume claims when launched from a resume—complete with Topic/Difficulty badges (`Easy`, `Medium`, `Hard`), 11-line code snapshots, Show/Hide Answer, and Copy Q&A.
5. **Live Interviewer Scorecard & Exports:** Per-question ratings (`Poor`–`Excellent`, `Skip`), interviewer notes, overall percentage score, summary table, Copy Text, Copy JSON, PNG Screenshot (`html2canvas`), and PDF Scorecard export (`jsPDF` + `jspdf-autotable`).
6. **Manual GitHub Repo Mode & Admin Panel:** Standalone manual repo inspector (3/day free-tier limit) plus password-protected Admin Panel unlocking unlimited repository reviews.

---

## 5. Chapter 8 Code Excerpts

### Excerpt A: Resume Parsing & Embedded Hyperlink Extraction (`app/lib/resume-parser.ts`)
```ts
async function parsePdfResume(buffer: Buffer): Promise<ParsedResume> {
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const { text } = await extractText(pdf, { mergePages: true });
  const cleanText = (typeof text === 'string' ? text : '').trim();

  if (cleanText.replace(/\s+/g, '').length < 30) {
    throw new ResumeParseError(
      'Could not extract readable text from this PDF. It appears to be empty or a scanned image-only PDF.',
      400
    );
  }

  const hyperlinkUrls: string[] = [];
  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const annotations = (await page.getAnnotations()) as Array<{ url?: string; unsafeUrl?: string }>;
    for (const annot of annotations) {
      const uri = annot.url || annot.unsafeUrl;
      if (typeof uri === 'string' && uri.trim().length > 0) hyperlinkUrls.push(uri.trim());
    }
  }

  return {
    text: cleanText,
    extractedLinks: extractAndClassifyGitHubLinks(cleanText, hyperlinkUrls),
  };
}
```

### Excerpt B: ATS Scoring & Strict Zod Schema Validation (`app/lib/resume-ats.ts`)
```ts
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
  extractedLinks: z.object({
    githubRepos: z.array(z.string()),
    githubProfiles: z.array(z.string()),
  }),
});
```

### Excerpt C: GitHub-to-Question-Card Proof-of-Work Bridge (`app/page.tsx`)
```tsx
const analyzeRepository = useCallback(async (targetUrl: string, resumeContext?: ResumeQuestionContext) => {
  const trimmed = targetUrl.trim();
  setError(null);
  if (!trimmed) return setError('Please enter a GitHub repository URL');
  if (!isAdmin && usage.count >= FREE_TIER_LIMIT) {
    return setError(`Daily limit reached (${FREE_TIER_LIMIT}/day). Try again tomorrow or sign in as Admin.`);
  }
  setRepoUrl(trimmed);
  setLoading(true);
  setData(null);
  try {
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoUrl: trimmed, ...(resumeContext ? { resumeContext } : {}) }),
    });
    const json = await res.json();
    if (!res.ok || !json.success) throw new Error(json.error || 'Analysis failed');
    setData(json);
    setSlideIndex(0);
  } catch (err) {
    setError(err instanceof Error ? err.message : 'Analysis failed');
  } finally {
    setLoading(false);
  }
}, [usage, isAdmin]);
```
