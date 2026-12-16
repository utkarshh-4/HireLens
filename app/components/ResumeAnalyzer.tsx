'use client';

import { useState, useRef, useCallback } from 'react';

export interface ResumeQuestionItem {
  tag: string;
  topic: string;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  question: string;
  answer: string;
  claimSource?: string;
}

export interface CandidateDetails {
  name: string;
  contact: string;
  headline: string;
  experienceYears: string;
  education: string[];
  certifications: string[];
  achievements: string[];
  probingAreas: string[];
}

export interface AtsEvaluationResult {
  overallScore: number;
  matchBand: 'Strong Match' | 'Moderate Match' | 'Needs Improvement';
  components: {
    exactSkillsMatch: number;
    semanticRelevance: number;
    experienceAlignment: number;
    resumeStructure: number;
  };
  matchedSkills: string[];
  missingSkills: string[];
  summary: string;
  resumeHighlights: {
    projects: string[];
    skills: string[];
  };
  candidateDetails: CandidateDetails;
  resumeQuestions: ResumeQuestionItem[];
  extractedLinks: {
    githubRepos: string[];
    githubProfiles: string[];
  };
}

interface PublicRepoItem {
  name: string;
  html_url: string;
  description: string | null;
  language: string | null;
  stargazers_count: number;
}

export interface ResumeQuestionContext {
  matchedSkills: string[];
  missingSkills: string[];
  resumeHighlights: {
    projects: string[];
    skills: string[];
  };
}

interface ResumeAnalyzerProps {
  onInspectRepo: (repoUrl: string, resumeContext?: ResumeQuestionContext) => void;
  onResumeAnalyzed?: (result: AtsEvaluationResult) => void;
  inspectingRepoUrl: string | null;
  isInspecting: boolean;
}

const MAX_FILE_BYTES = 5 * 1024 * 1024;

const SAMPLE_JD = `Senior Full-Stack Engineer (Next.js / TypeScript / AI)

We are seeking a Full-Stack Engineer to build AI-powered developer tools and scalable web applications.

Requirements:
- 3+ years of experience with TypeScript, React, and Next.js (App Router)
- Strong backend API design skills in Node.js (REST APIs, validation with Zod)
- Experience integrating LLM APIs (Google Gemini, Groq, or OpenAI) and structured JSON outputs
- Proficiency with Tailwind CSS, Git/GitHub workflows, and automated testing
- Bonus: PDF/document parsing, authentication/session management, and cloud deployment`;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function extractUsernameFromProfile(profileUrl: string): string | null {
  try {
    const parsed = new URL(profileUrl);
    const parts = parsed.pathname.split('/').filter(Boolean);
    return parts[0] || null;
  } catch {
    return null;
  }
}

export default function ResumeAnalyzer({
  onInspectRepo,
  onResumeAnalyzed,
  inspectingRepoUrl,
  isInspecting,
}: ResumeAnalyzerProps) {
  const [file, setFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [jobDescription, setJobDescription] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [atsResult, setAtsResult] = useState<AtsEvaluationResult | null>(null);

  // Profile public repos & fallback input
  const [profileRepos, setProfileRepos] = useState<Record<string, PublicRepoItem[]>>({});
  const [profileLoading, setProfileLoading] = useState<Record<string, boolean>>({});
  const [profileError, setProfileError] = useState<Record<string, string>>({});
  const [fallbackRepoUrl, setFallbackRepoUrl] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);

  const validateAndSelectFile = useCallback((candidate: File | null) => {
    setValidationError(null);
    if (!candidate) return;

    const lower = candidate.name.toLowerCase();
    if (!lower.endsWith('.pdf') && !lower.endsWith('.docx')) {
      setValidationError('Invalid file type. Please upload a .pdf or .docx file.');
      return;
    }
    if (candidate.size === 0) {
      setValidationError('Selected file is empty.');
      return;
    }
    if (candidate.size > MAX_FILE_BYTES) {
      setValidationError('File exceeds the 5 MB maximum size limit.');
      return;
    }
    setFile(candidate);
  }, []);

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const dropped = e.dataTransfer.files?.[0] || null;
    validateAndSelectFile(dropped);
  };

  const handleAnalyzeResume = async () => {
    setValidationError(null);
    if (!file) {
      setValidationError('Please upload a PDF or DOCX resume.');
      return;
    }
    if (!jobDescription.trim()) {
      setValidationError('Please enter a Target Job Description.');
      return;
    }

    setLoading(true);
    setAtsResult(null);
    setProfileRepos({});
    setProfileError({});

    try {
      const formData = new FormData();
      formData.append('resume', file);
      formData.append('jobDescription', jobDescription.trim());

      const res = await fetch('/api/resume/analyze', {
        method: 'POST',
        body: formData,
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'Failed to analyze resume.');
      }
      const parsed = json as AtsEvaluationResult;
      setAtsResult(parsed);
      onResumeAnalyzed?.(parsed);
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : 'Resume analysis failed.');
    } finally {
      setLoading(false);
    }
  };

  const fetchProfileRepos = async (profileUrl: string) => {
    const username = extractUsernameFromProfile(profileUrl);
    if (!username) return;
    setProfileLoading((prev) => ({ ...prev, [profileUrl]: true }));
    setProfileError((prev) => ({ ...prev, [profileUrl]: '' }));
    try {
      const res = await fetch(
        `https://api.github.com/users/${encodeURIComponent(username)}/repos?sort=updated&per_page=6`
      );
      if (!res.ok) {
        throw new Error(`GitHub returned ${res.status} for @${username}`);
      }
      const items = (await res.json()) as PublicRepoItem[];
      setProfileRepos((prev) => ({ ...prev, [profileUrl]: items }));
    } catch (err) {
      setProfileError((prev) => ({
        ...prev,
        [profileUrl]: err instanceof Error ? err.message : 'Failed to load public repos',
      }));
    } finally {
      setProfileLoading((prev) => ({ ...prev, [profileUrl]: false }));
    }
  };

  const score = atsResult?.overallScore ?? 0;
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (score / 100) * circumference;

  const matchBadgeClass =
    atsResult?.matchBand === 'Strong Match'
      ? 'bg-[#B2E8C8] text-[#1A1917]'
      : atsResult?.matchBand === 'Moderate Match'
        ? 'bg-[#F9E491] text-[#1A1917]'
        : 'bg-[#F5B7B1] text-[#1A1917]';

  const componentBars = atsResult
    ? [
        { label: 'Exact Skills Match', value: atsResult.components.exactSkillsMatch, max: 50 },
        { label: 'Semantic Relevance', value: atsResult.components.semanticRelevance, max: 20 },
        { label: 'Experience Alignment', value: atsResult.components.experienceAlignment, max: 15 },
        { label: 'Resume Structure', value: atsResult.components.resumeStructure, max: 15 },
      ]
    : [];

  return (
    <div className="space-y-8">
      {/* Step 1 — Upload & JD Panel */}
      <section className="bg-card border border-subtle rounded-3xl p-6 md:p-8 shadow-sm space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="inline-block px-2.5 py-1 rounded-md bg-accent-yellow text-[#141413] text-xs font-bold uppercase tracking-wider mb-2">
              Step 1
            </span>
            <h2 className="text-xl md:text-2xl font-bold text-primary">
              Upload Resume &amp; Target Job Description
            </h2>
          </div>
        </div>

        {/* Drag & Drop Zone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
          onClick={() => !file && fileInputRef.current?.click()}
          className={`bg-dropzone border-2 border-dashed rounded-2xl p-6 transition-all ${
            dragActive
              ? 'border-accent-yellow scale-[1.01]'
              : 'border-dropzone-border'
          } ${!file ? 'cursor-pointer hover:opacity-95' : ''}`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            className="hidden"
            onChange={(e) => validateAndSelectFile(e.target.files?.[0] || null)}
          />

          {!file ? (
            <div className="flex flex-col items-center text-center py-4">
              <div className="w-12 h-12 rounded-xl bg-accent-yellow text-[#141413] -rotate-3 flex items-center justify-center shadow-sm mb-3">
                <svg className="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
              </div>
              <p className="text-base font-semibold text-primary mb-1">
                Drop your resume here, or click to browse
              </p>
              <p className="text-xs text-secondary mb-3">
                Extracts plain text and embedded clickable GitHub hyperlinks
              </p>
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-1 bg-card border border-subtle rounded-md text-xs font-mono text-primary">
                  PDF
                </span>
                <span className="px-2.5 py-1 bg-card border border-subtle rounded-md text-xs font-mono text-primary">
                  DOCX
                </span>
                <span className="px-2.5 py-1 bg-card border border-subtle rounded-md text-xs text-secondary">
                  Max 5 MB
                </span>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-4 bg-card border border-subtle rounded-xl p-4">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-lg bg-accent-yellow text-[#141413] flex items-center justify-center font-bold text-xs shrink-0 uppercase">
                  {file.name.toLowerCase().endsWith('.pdf') ? 'PDF' : 'DOCX'}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-primary truncate">{file.name}</p>
                  <p className="text-xs text-secondary">{formatBytes(file.size)}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setFile(null);
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }}
                aria-label="Remove selected file"
                className="p-2 rounded-lg bg-sidebar hover:bg-[#F5B7B1] text-secondary hover:text-[#1A1917] border border-subtle transition-colors shrink-0"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
          )}
        </div>

        {/* Target Job Description */}
        <div>
          <div className="flex items-center justify-between gap-2 mb-2">
            <label htmlFor="jobDescription" className="block text-sm font-semibold text-primary">
              Target Job Description
            </label>
            <button
              type="button"
              onClick={() => setJobDescription(SAMPLE_JD)}
              className="px-3 py-1 bg-sidebar hover:bg-dropzone border border-subtle rounded-lg text-xs font-medium text-primary transition-colors"
            >
              Load Sample JD
            </button>
          </div>
          <textarea
            id="jobDescription"
            value={jobDescription}
            onChange={(e) => setJobDescription(e.target.value)}
            placeholder="Paste the target job description, required skills, and responsibilities..."
            rows={5}
            className="w-full px-4 py-3 bg-sidebar border border-subtle rounded-xl text-sm text-primary placeholder:text-secondary focus:outline-none focus:ring-2 focus:ring-accent-yellow transition-all"
          />
        </div>

        {validationError && (
          <div className="px-4 py-3 bg-[#F5B7B1] border border-subtle rounded-xl text-[#1A1917] text-sm font-medium flex items-center gap-2.5">
            <svg className="w-5 h-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            {validationError}
          </div>
        )}

        <div className="flex items-center justify-end">
          <button
            type="button"
            onClick={handleAnalyzeResume}
            disabled={loading}
            className="w-full sm:w-auto px-8 py-3.5 bg-btn-primary text-btn-primary-text hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed rounded-xl font-bold shadow-[0_3px_0_0_var(--accent-yellow)] transition-all"
          >
            {loading ? (
              <span className="flex items-center justify-center gap-2">
                <svg className="animate-spin h-4 w-4" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
                Analyzing Resume...
              </span>
            ) : (
              'Analyze Resume'
            )}
          </button>
        </div>
      </section>

      {/* Step 2 — ATS Results Dashboard */}
      {atsResult && (
        <section className="bg-card border border-subtle rounded-3xl p-6 md:p-8 shadow-sm space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-300">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <span className="inline-block px-2.5 py-1 rounded-md bg-accent-yellow text-[#141413] text-xs font-bold uppercase tracking-wider mb-2">
                Step 2
              </span>
              <h2 className="text-xl md:text-2xl font-bold text-primary">ATS Evaluation Results</h2>
            </div>
            <span className={`px-3.5 py-1.5 rounded-full text-xs font-bold uppercase tracking-wider ${matchBadgeClass}`}>
              {atsResult.matchBand}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-8 items-center">
            {/* Circular Score Gauge */}
            <div className="flex flex-col items-center justify-center bg-sidebar border border-subtle rounded-2xl p-6">
              <div className="relative w-36 h-36 flex items-center justify-center">
                <svg className="w-36 h-36 -rotate-90" viewBox="0 0 128 128">
                  <circle
                    cx="64"
                    cy="64"
                    r={radius}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="10"
                    className="text-subtle opacity-40"
                  />
                  <circle
                    cx="64"
                    cy="64"
                    r={radius}
                    fill="none"
                    stroke="var(--accent-yellow)"
                    strokeWidth="10"
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    strokeDashoffset={strokeDashoffset}
                    className="transition-all duration-700"
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-4xl font-black text-primary">{atsResult.overallScore}</span>
                  <span className="text-xs font-semibold text-secondary">/ 100</span>
                </div>
              </div>
              <p className="text-xs font-semibold text-secondary uppercase tracking-wider mt-3">
                Overall ATS Score
              </p>
            </div>

            {/* 4 Horizontal Component Bars */}
            <div className="md:col-span-2 space-y-4">
              {componentBars.map((bar) => {
                const pct = Math.min(100, Math.round((bar.value / bar.max) * 100));
                return (
                  <div key={bar.label}>
                    <div className="flex items-center justify-between text-sm mb-1.5">
                      <span className="font-medium text-primary">{bar.label}</span>
                      <span className="font-mono font-semibold text-secondary">
                        {bar.value} / {bar.max}
                      </span>
                    </div>
                    <div className="w-full h-2.5 bg-sidebar border border-subtle rounded-full overflow-hidden">
                      <div
                        className="h-full bg-accent-yellow rounded-full transition-all duration-500"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* AI Summary */}
          <div className="bg-dropzone border border-subtle rounded-2xl p-5">
            <h3 className="text-xs font-bold text-secondary uppercase tracking-wider mb-2">
              AI Recruiter Summary
            </h3>
            <p className="text-sm md:text-base text-primary leading-relaxed">{atsResult.summary}</p>
          </div>

          {/* Candidate Dossier (All Interviewer Insights from Resume) */}
          {atsResult.candidateDetails && (
            <div className="bg-sidebar border border-subtle rounded-2xl p-5 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-subtle pb-4">
                <div>
                  <span className="inline-block px-2 py-0.5 rounded bg-[#B7C4FF] text-[#1A1917] text-[11px] font-bold uppercase mb-1.5">
                    Candidate Dossier
                  </span>
                  <h3 className="text-lg font-bold text-primary">
                    {atsResult.candidateDetails.name}
                  </h3>
                  <p className="text-sm text-secondary">
                    {atsResult.candidateDetails.headline} • {atsResult.candidateDetails.experienceYears}
                  </p>
                </div>
                <div className="text-xs text-secondary bg-card border border-subtle px-3 py-2 rounded-xl">
                  {atsResult.candidateDetails.contact}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                <div className="bg-card border border-subtle rounded-xl p-4">
                  <h4 className="text-xs font-bold text-secondary uppercase tracking-wider mb-2">
                    Key Projects ({atsResult.resumeHighlights.projects.length})
                  </h4>
                  {atsResult.resumeHighlights.projects.length > 0 ? (
                    <ul className="space-y-1.5 text-primary text-xs list-disc list-inside">
                      {atsResult.resumeHighlights.projects.map((p, idx) => (
                        <li key={idx}>{p}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-secondary">No specific projects listed.</p>
                  )}
                </div>

                <div className="bg-card border border-subtle rounded-xl p-4">
                  <h4 className="text-xs font-bold text-secondary uppercase tracking-wider mb-2">
                    Education &amp; Certifications
                  </h4>
                  {[...atsResult.candidateDetails.education, ...atsResult.candidateDetails.certifications].length > 0 ? (
                    <ul className="space-y-1.5 text-primary text-xs list-disc list-inside">
                      {atsResult.candidateDetails.education.map((ed, idx) => (
                        <li key={`ed-${idx}`}>{ed}</li>
                      ))}
                      {atsResult.candidateDetails.certifications.map((cert, idx) => (
                        <li key={`cert-${idx}`}>{cert}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-secondary">No education or certifications detected.</p>
                  )}
                </div>

                <div className="bg-card border border-subtle rounded-xl p-4">
                  <h4 className="text-xs font-bold text-secondary uppercase tracking-wider mb-2">
                    Achievements &amp; Impact
                  </h4>
                  {atsResult.candidateDetails.achievements.length > 0 ? (
                    <ul className="space-y-1.5 text-primary text-xs list-disc list-inside">
                      {atsResult.candidateDetails.achievements.map((ach, idx) => (
                        <li key={idx}>{ach}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-secondary">No quantified achievements listed.</p>
                  )}
                </div>

                <div className="bg-card border border-subtle rounded-xl p-4">
                  <h4 className="text-xs font-bold text-secondary uppercase tracking-wider mb-2">
                    Interviewer Probing Areas
                  </h4>
                  {atsResult.candidateDetails.probingAreas.length > 0 ? (
                    <ul className="space-y-1.5 text-primary text-xs list-disc list-inside">
                      {atsResult.candidateDetails.probingAreas.map((area, idx) => (
                        <li key={idx}>{area}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-secondary">No major gaps flagged.</p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Matched & Missing Skills */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="bg-success-bg border border-success-border rounded-2xl p-5">
              <h3 className="text-sm font-bold text-primary mb-3 flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-success-dot" />
                Matched Skills ({atsResult.matchedSkills.length})
              </h3>
              {atsResult.matchedSkills.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {atsResult.matchedSkills.map((skill) => (
                    <span
                      key={skill}
                      className="px-2.5 py-1 rounded-lg bg-[#B2E8C8] text-[#1A1917] text-xs font-semibold"
                    >
                      {skill}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-secondary">No direct skill matches detected.</p>
              )}
            </div>

            <div className="bg-[#F5B7B1]/25 border border-[#F5B7B1] rounded-2xl p-5">
              <h3 className="text-sm font-bold text-primary mb-3 flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-[#DC2626]" />
                Missing Skills ({atsResult.missingSkills.length})
              </h3>
              {atsResult.missingSkills.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {atsResult.missingSkills.map((skill) => (
                    <span
                      key={skill}
                      className="px-2.5 py-1 rounded-lg bg-[#F5B7B1] text-[#1A1917] text-xs font-semibold"
                    >
                      {skill}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-secondary">No missing required skills flagged.</p>
              )}
            </div>
          </div>

          {/* Step 3 — Extracted GitHub Links (Proof-of-Work Bridge) */}
          <div className="pt-4 border-t border-subtle space-y-5">
            <div>
              <span className="inline-block px-2.5 py-1 rounded-md bg-accent-yellow text-[#141413] text-xs font-bold uppercase tracking-wider mb-2">
                Step 3
              </span>
              <h3 className="text-lg md:text-xl font-bold text-primary">
                Extracted GitHub Links (Proof-of-Work Bridge)
              </h3>
              <p className="text-xs text-secondary mt-1">
                Inspect any extracted repository directly to generate line-specific interview questions.
              </p>
            </div>

            {atsResult.extractedLinks.githubRepos.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {atsResult.extractedLinks.githubRepos.map((repo) => {
                  const isThisInspecting = isInspecting && inspectingRepoUrl === repo;
                  return (
                    <div
                      key={repo}
                      className="bg-sidebar border border-subtle rounded-2xl p-4 flex flex-col justify-between gap-4"
                    >
                      <div>
                        <span className="inline-block px-2 py-0.5 rounded bg-[#B7C4FF] text-[#1A1917] text-[11px] font-bold uppercase mb-2">
                          Repository
                        </span>
                        <a
                          href={repo}
                          target="_blank"
                          rel="noreferrer"
                          className="block text-sm font-mono font-semibold text-accent-link hover:underline break-all"
                        >
                          {repo}
                        </a>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onInspectRepo(repo, {
                            matchedSkills: atsResult.matchedSkills,
                            missingSkills: atsResult.missingSkills,
                            resumeHighlights: atsResult.resumeHighlights,
                          })
                        }
                        disabled={isInspecting}
                        className="w-full px-4 py-2.5 bg-btn-primary text-btn-primary-text hover:opacity-90 disabled:opacity-40 rounded-xl text-xs font-bold shadow-[0_2px_0_0_var(--accent-yellow)] transition-all"
                      >
                        {isThisInspecting ? 'Inspecting Repo...' : 'Inspect Repo & Generate Questions'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {atsResult.extractedLinks.githubProfiles.length > 0 && (
              <div className="space-y-4">
                {atsResult.extractedLinks.githubProfiles.map((profile) => {
                  const loadedRepos = profileRepos[profile];
                  const isLoadingProfile = profileLoading[profile];
                  const errMsg = profileError[profile];
                  return (
                    <div
                      key={profile}
                      className="bg-sidebar border border-subtle rounded-2xl p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <span className="inline-block px-2 py-0.5 rounded bg-[#F9E491] text-[#1A1917] text-[11px] font-bold uppercase mr-2">
                            GitHub Profile
                          </span>
                          <a
                            href={profile}
                            target="_blank"
                            rel="noreferrer"
                            className="text-sm font-mono font-semibold text-accent-link hover:underline break-all"
                          >
                            {profile}
                          </a>
                        </div>
                        <button
                          type="button"
                          onClick={() => fetchProfileRepos(profile)}
                          disabled={isLoadingProfile}
                          className="px-3.5 py-2 bg-card hover:bg-dropzone border border-subtle rounded-xl text-xs font-semibold text-primary transition-colors"
                        >
                          {isLoadingProfile ? 'Loading Repos...' : 'Fetch Public Repos'}
                        </button>
                      </div>

                      {errMsg && <p className="text-xs text-[#DC2626]">{errMsg}</p>}

                      {loadedRepos && loadedRepos.length > 0 && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
                          {loadedRepos.map((item) => (
                            <div
                              key={item.html_url}
                              className="bg-card border border-subtle rounded-xl p-3 flex flex-col justify-between gap-2"
                            >
                              <div>
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-sm font-semibold text-primary truncate">
                                    {item.name}
                                  </span>
                                  {item.language && (
                                    <span className="text-[11px] px-2 py-0.5 rounded bg-sidebar border border-subtle text-secondary">
                                      {item.language}
                                    </span>
                                  )}
                                </div>
                                {item.description && (
                                  <p className="text-xs text-secondary line-clamp-2 mt-1">
                                    {item.description}
                                  </p>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  onInspectRepo(item.html_url, {
                                    matchedSkills: atsResult.matchedSkills,
                                    missingSkills: atsResult.missingSkills,
                                    resumeHighlights: atsResult.resumeHighlights,
                                  })
                                }
                                disabled={isInspecting}
                                className="w-full px-3 py-2 bg-btn-primary text-btn-primary-text hover:opacity-90 disabled:opacity-40 rounded-lg text-xs font-bold transition-all"
                              >
                                {isInspecting && inspectingRepoUrl === item.html_url
                                  ? 'Inspecting...'
                                  : 'Inspect Repo & Generate Questions'}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Graceful fallback when no direct repo links were found */}
            {atsResult.extractedLinks.githubRepos.length === 0 && (
              <div className="bg-dropzone border border-dashed border-dropzone-border rounded-2xl p-4 space-y-3">
                <p className="text-xs font-medium text-primary">
                  {atsResult.extractedLinks.githubProfiles.length > 0
                    ? 'Only a GitHub profile URL was found. Fetch public repos above or paste a specific repository URL below:'
                    : 'No GitHub repository links were detected in this resume. Paste a repository URL below to inspect:'}
                </p>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={fallbackRepoUrl}
                    onChange={(e) => setFallbackRepoUrl(e.target.value)}
                    placeholder="https://github.com/owner/repo"
                    className="flex-1 px-4 py-2.5 bg-card border border-subtle rounded-xl text-sm text-primary placeholder:text-secondary focus:outline-none focus:ring-2 focus:ring-accent-yellow"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      fallbackRepoUrl.trim() &&
                      onInspectRepo(fallbackRepoUrl.trim(), {
                        matchedSkills: atsResult.matchedSkills,
                        missingSkills: atsResult.missingSkills,
                        resumeHighlights: atsResult.resumeHighlights,
                      })
                    }
                    disabled={isInspecting || !fallbackRepoUrl.trim()}
                    className="px-5 py-2.5 bg-btn-primary text-btn-primary-text hover:opacity-90 disabled:opacity-40 rounded-xl text-xs font-bold shadow-[0_2px_0_0_var(--accent-yellow)] transition-all"
                  >
                    Inspect Repo &amp; Generate Questions
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
