'use client';

import { useState, useEffect, useRef, useCallback, useMemo, useSyncExternalStore } from 'react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import html2canvas from 'html2canvas';
import ThemeToggle from '@/app/components/ThemeToggle';
import ResumeAnalyzer, {
  type AtsEvaluationResult,
  type ResumeQuestionContext,
} from '@/app/components/ResumeAnalyzer';

// --- Types ---
interface CodeSnapshot {
  lineNumber: number;
  snippet: string;
}

interface FileBlock {
  fileName: string;
  questions: string;
  codeSnapshots: CodeSnapshot[];
}

interface AnalyzeResponse {
  success: boolean;
  repo: string;
  files: FileBlock[];
  readmeQuestions: string;
  genericQuestions: string;
  warnings: string[];
  summary: { successfulFiles: number; totalFiles: number; totalQuestions: number };
  timing: { totalMs: number };
}

interface ParsedQuestion {
  id: string;
  tag: string;
  category: 'Code Logic' | 'Project Logic' | 'Documentation' | 'Generic' | 'Resume';
  lineNumber: number | null;
  question: string;
  answer: string;
  snippet?: string;
  topic?: string;
  difficulty?: 'Easy' | 'Medium' | 'Hard';
}

interface SlideData {
  title: string;
  fileName?: string;
  questions: ParsedQuestion[];
}

interface ScoreEntry {
  rating: 'Poor' | 'Average' | 'Good' | 'Excellent' | 'Skip' | null;
  note: string;
}

// --- Constants ---
const RATING_VALUES: Record<string, number> = {
  Poor: 25,
  Average: 50,
  Good: 75,
  Excellent: 100,
  Skip: 0,
};

const RATINGS: Array<ScoreEntry['rating']> = ['Poor', 'Average', 'Good', 'Excellent', 'Skip'];

const EXAMPLE_REPOS = [
  { label: 'Hello-World', url: 'https://github.com/octocat/Hello-World' },
  { label: 'Tailwind CSS', url: 'https://github.com/tailwindlabs/tailwindcss' },
  { label: 'FastAPI', url: 'https://github.com/tiangolo/fastapi' },
];

const FREE_TIER_LIMIT = 3;
const FREE_TIER_KEY = 'hirelens_usage';
const SCORES_KEY = 'hirelens_scores';

// --- Utilities ---
function parseQuestions(raw: string, snapshots: CodeSnapshot[] = [], prefix: string = 'q'): ParsedQuestion[] {
  if (!raw) return [];
  const out: ParsedQuestion[] = [];
  const lines = raw.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    const tagMatch = line.match(/^\[(C\d?|P\d?|D|G\d?)\]\s*(.*)/);
    if (tagMatch) {
      const tag = tagMatch[1];
      let questionText = tagMatch[2];
      let j = i + 1;
      const ansLines: string[] = [];
      let foundAnswer = false;
      while (j < lines.length) {
        const lj = lines[j].trim();
        if (/^\[(C\d?|P\d?|D|G\d?)\]/.test(lj)) break;
        if (/^A:\s*/i.test(lj)) {
          foundAnswer = true;
          ansLines.push(lj.replace(/^A:\s*/i, ''));
          j++;
          while (j < lines.length) {
            const lk = lines[j].trim();
            if (/^\[(C\d?|P\d?|D|G\d?)\]/.test(lk)) break;
            if (lk.length > 0) ansLines.push(lk);
            j++;
          }
          break;
        } else if (!foundAnswer && lj.length > 0) {
          questionText += ' ' + lj;
        }
        j++;
      }
      const answer = ansLines.join(' ').trim();

      let category: ParsedQuestion['category'] = 'Generic';
      if (tag.startsWith('C')) category = 'Code Logic';
      else if (tag.startsWith('P')) category = 'Project Logic';
      else if (tag === 'D') category = 'Documentation';
      else if (tag.startsWith('G')) category = 'Generic';

      const lineMatch = questionText.match(/Line\s*(\d+)\s*[:.]?/i);
      const lineNumber = lineMatch ? parseInt(lineMatch[1], 10) : null;

      let snippet: string | undefined;
      if (lineNumber !== null) {
        const found = snapshots.find((s) => s.lineNumber === lineNumber);
        if (found) snippet = found.snippet;
      }

      const metaMatch = questionText.match(
        /\[Topic:\s*([^|\]]+?)\s*\|\s*Difficulty:\s*(Easy|Medium|Hard)\]/i
      );
      const topic = metaMatch ? metaMatch[1].trim() : undefined;
      const rawDiff = metaMatch ? metaMatch[2].toLowerCase() : undefined;
      const difficulty: ParsedQuestion['difficulty'] =
        rawDiff === 'easy'
          ? 'Easy'
          : rawDiff === 'medium'
            ? 'Medium'
            : rawDiff === 'hard'
              ? 'Hard'
              : undefined;
      const cleanedQuestion = questionText
        .replace(/\[Topic:\s*[^|\]]+?\s*\|\s*Difficulty:\s*(?:Easy|Medium|Hard)\]/gi, '')
        .trim();

      out.push({
        id: `${prefix}:${tag}-${out.length}`,
        tag,
        category,
        lineNumber,
        question: cleanedQuestion,
        answer,
        snippet,
        topic,
        difficulty,
      });
      i = j;
    } else {
      i++;
    }
  }
  return out;
}

const EMPTY_SCORES: Record<string, ScoreEntry> = {};

function subscribeLocalStorage(callback: () => void) {
  window.addEventListener('storage', callback);
  window.addEventListener('hirelens-storage', callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener('hirelens-storage', callback);
  };
}

function readUsageRaw(): string {
  try {
    return localStorage.getItem(FREE_TIER_KEY) || '';
  } catch {
    return '';
  }
}

function readScoresRaw(): string {
  try {
    return localStorage.getItem(SCORES_KEY) || '';
  } catch {
    return '';
  }
}

function notifyStorageChange() {
  window.dispatchEvent(new Event('hirelens-storage'));
}

// --- Main Page Component ---
export default function Home() {
  const [activeTab, setActiveTab] = useState<'dashboard' | 'account' | 'admin'>('dashboard');

  // --- Admin State ---
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminConfigured, setAdminConfigured] = useState(true);
  const [adminUsername, setAdminUsername] = useState('admin');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);

  // --- Dashboard State ---
  const [dashboardMode, setDashboardMode] = useState<'resume' | 'github'>('resume');
  const [repoUrl, setRepoUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<AnalyzeResponse | null>(null);
  const [resumeSlide, setResumeSlide] = useState<SlideData | null>(null);
  const [slideIndex, setSlideIndex] = useState(0);
  const [showAnswers, setShowAnswers] = useState<Record<string, boolean>>({});
  const [showNotes, setShowNotes] = useState<Record<string, boolean>>({});
  const [showSummary, setShowSummary] = useState(false);
  const [showScorecardModal, setShowScorecardModal] = useState(false);

  // --- Account State ---
  const [candidateName, setCandidateName] = useState('');
  const [interviewerName, setInterviewerName] = useState('');
  const [roleApplied, setRoleApplied] = useState('');

  const resultsRef = useRef<HTMLDivElement>(null);

  // --- Persisted State via useSyncExternalStore ---
  const usageRaw = useSyncExternalStore(subscribeLocalStorage, readUsageRaw, () => '');
  const usage = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    if (!usageRaw) return { count: 0, date: today };
    try {
      const parsed = JSON.parse(usageRaw);
      if (parsed && parsed.date === today && typeof parsed.count === 'number') {
        return parsed as { count: number; date: string };
      }
    } catch { }
    return { count: 0, date: today };
  }, [usageRaw]);

  const scoresRaw = useSyncExternalStore(subscribeLocalStorage, readScoresRaw, () => '');
  const scores = useMemo<Record<string, ScoreEntry>>(() => {
    if (!scoresRaw) return EMPTY_SCORES;
    try {
      const parsed = JSON.parse(scoresRaw);
      return parsed && typeof parsed === 'object' ? parsed : EMPTY_SCORES;
    } catch {
      return EMPTY_SCORES;
    }
  }, [scoresRaw]);

  const updateScores = useCallback((updater: (prev: Record<string, ScoreEntry>) => Record<string, ScoreEntry>) => {
    const next = updater(scores);
    try {
      localStorage.setItem(SCORES_KEY, JSON.stringify(next));
      notifyStorageChange();
    } catch { }
  }, [scores]);

  const slides = useMemo<SlideData[]>(() => {
    const out: SlideData[] = [];
    if (resumeSlide && resumeSlide.questions.length > 0) {
      out.push(resumeSlide);
    }
    if (data) {
      const fileSlides: SlideData[] = data.files.map((f) => ({
        title: f.fileName,
        fileName: f.fileName,
        questions: parseQuestions(f.questions, f.codeSnapshots, f.fileName),
      }));
      out.push(...fileSlides);

      const finalQs: ParsedQuestion[] = [
        ...parseQuestions(data.readmeQuestions, [], 'readme'),
        ...parseQuestions(data.genericQuestions, [], 'generic'),
      ];
      if (finalQs.length > 0) {
        out.push({ title: 'Documentation & Domain', questions: finalQs });
      }
    }
    return out;
  }, [data, resumeSlide]);

  useEffect(() => {
    let active = true;
    fetch('/api/admin/session')
      .then((res) => res.json())
      .then((json) => {
        if (!active) return;
        setIsAdmin(Boolean(json?.isAdmin));
        setAdminConfigured(json?.configured !== false);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (activeTab !== 'dashboard') return;
    const handler = (e: KeyboardEvent) => {
      if (slides.length === 0) return;
      const target = e.target as HTMLElement;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (e.key === 'ArrowRight') {
        setSlideIndex((i) => Math.min(i + 1, slides.length - 1));
      } else if (e.key === 'ArrowLeft') {
        setSlideIndex((i) => Math.max(i - 1, 0));
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [slides.length, activeTab]);

  // --- Handlers ---
  const handleAdminLogin = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminError(null);
    setAdminLoading(true);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: adminUsername, password: adminPassword }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Admin login failed');
      }
      setIsAdmin(true);
      setAdminPassword('');
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'Admin login failed');
    } finally {
      setAdminLoading(false);
    }
  }, [adminUsername, adminPassword]);

  const handleAdminLogout = useCallback(async () => {
    try {
      await fetch('/api/admin/logout', { method: 'POST' });
    } catch {}
    setIsAdmin(false);
  }, []);

  const resetLocalUsage = useCallback(() => {
    const today = new Date().toISOString().slice(0, 10);
    try {
      localStorage.setItem(FREE_TIER_KEY, JSON.stringify({ count: 0, date: today }));
      notifyStorageChange();
    } catch {}
  }, []);

  const analyzeRepository = useCallback(async (targetUrl: string, resumeContext?: ResumeQuestionContext) => {
    const trimmed = targetUrl.trim();
    setError(null);
    if (!trimmed) {
      setError('Please enter a GitHub repository URL');
      return;
    }
    if (!isAdmin && usage.count >= FREE_TIER_LIMIT) {
      setError(`Daily limit reached (${FREE_TIER_LIMIT}/day). Try again tomorrow or sign in as Admin.`);
      return;
    }
    setRepoUrl(trimmed);
    setLoading(true);
    setData(null);
    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repoUrl: trimmed,
          ...(resumeContext ? { resumeContext } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        if (res.status === 404) {
          throw new Error(json.error || 'Repository not found or is private. Please check that the repo is public.');
        }
        if (res.status === 429 || res.status === 403) {
          throw new Error(json.error || 'GitHub API rate limit reached. Please wait a moment or configure GITHUB_TOKEN.');
        }
        const detail = Array.isArray(json.warnings) && json.warnings.length > 0
          ? ` (${json.warnings[0]})`
          : '';
        throw new Error((json.error || 'Analysis failed') + detail);
      }
      setData(json);
      setSlideIndex(0);
      if (!isAdmin) {
        const today = new Date().toISOString().slice(0, 10);
        const next = { count: usage.count + 1, date: today };
        try {
          localStorage.setItem(FREE_TIER_KEY, JSON.stringify(next));
          notifyStorageChange();
        } catch { }
      }
      setTimeout(() => {
        resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Analysis failed');
    } finally {
      setLoading(false);
    }
  }, [usage, isAdmin]);

  const handleResumeAnalyzed = useCallback((result: AtsEvaluationResult) => {
    if (result.candidateDetails?.name && result.candidateDetails.name !== 'Candidate') {
      setCandidateName((prev) => prev || result.candidateDetails.name);
    }
    const questions: ParsedQuestion[] = (result.resumeQuestions || []).map((rq, idx) => ({
      id: `resume:${rq.tag}-${idx}`,
      tag: rq.tag,
      category: 'Resume',
      lineNumber: null,
      question: rq.question,
      answer: rq.answer,
      snippet: rq.claimSource ? `Resume Claim: ${rq.claimSource}` : undefined,
      topic: rq.topic,
      difficulty: rq.difficulty,
    }));
    if (questions.length > 0) {
      setResumeSlide({
        title: `Resume Deep-Dive — ${result.candidateDetails?.name || 'Candidate'}`,
        fileName: 'Resume Insights',
        questions,
      });
      setSlideIndex(0);
    } else {
      setResumeSlide(null);
    }
  }, []);

  const handleAnalyze = useCallback(() => {
    void analyzeRepository(repoUrl);
  }, [analyzeRepository, repoUrl]);

  const toggleAnswer = (id: string) => setShowAnswers((s) => ({ ...s, [id]: !s[id] }));
  const toggleNote = (id: string) => setShowNotes((s) => ({ ...s, [id]: !s[id] }));

  const setRating = (id: string, rating: ScoreEntry['rating']) => {
    updateScores((s) => ({ ...s, [id]: { rating, note: s[id]?.note || '' } }));
  };

  const setNote = (id: string, note: string) => {
    updateScores((s) => ({ ...s, [id]: { rating: s[id]?.rating || null, note } }));
  };

  const copyQA = async (q: ParsedQuestion) => {
    const text = `Q: ${q.question}\n\nA: ${q.answer}`;
    try { await navigator.clipboard.writeText(text); } catch { }
  };

  const clearAllScores = () => {
    if (confirm('Clear all ratings and notes?')) {
      updateScores(() => EMPTY_SCORES);
    }
  };

  const computeOverallScore = (): { percent: number; rated: number; total: number } => {
    const allQs: ParsedQuestion[] = slides.flatMap((s) => s.questions);
    let sum = 0;
    let rated = 0;
    for (const q of allQs) {
      const sc = scores[q.id];
      if (sc?.rating && sc.rating !== 'Skip') {
        sum += RATING_VALUES[sc.rating];
        rated++;
      }
    }
    const percent = rated === 0 ? 0 : Math.round(sum / rated);
    return { percent, rated, total: allQs.length };
  };

  const downloadScreenshot = async () => {
    if (!resultsRef.current) return;
    try {
      const canvas = await html2canvas(resultsRef.current, { backgroundColor: '#09090b', scale: 2 });
      const link = document.createElement('a');
      link.download = `hirelens-${data?.repo.replace('/', '-') || 'report'}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    } catch (err) {
      console.error('Screenshot failed:', err);
    }
  };

  const copyScorecard = async () => {
    const allQs = slides.flatMap((s) => s.questions);
    const lines = allQs.map((q) => {
      const sc = scores[q.id];
      return `[${q.tag}] ${q.question}\nRating: ${sc?.rating || 'Not rated'}\nNote: ${sc?.note || '-'}\n`;
    });
    const text = `HireLens Scorecard — ${data?.repo || ''}\n\n${lines.join('\n')}`;
    try { await navigator.clipboard.writeText(text); } catch { }
  };

  const copyJSON = async () => {
    const payload = {
      candidate: candidateName,
      interviewer: interviewerName,
      role: roleApplied,
      repo: data?.repo,
      overall: computeOverallScore(),
      questions: slides.flatMap((s) =>
        s.questions.map((q) => ({
          slide: s.title,
          tag: q.tag,
          category: q.category,
          question: q.question,
          rating: scores[q.id]?.rating || null,
          note: scores[q.id]?.note || '',
        }))
      ),
    };
    try { await navigator.clipboard.writeText(JSON.stringify(payload, null, 2)); } catch { }
  };

  const generatePDF = () => {
    const doc = new jsPDF();
    const overall = computeOverallScore();

    doc.setFontSize(20);
    doc.text('HireLens Interview Scorecard', 14, 20);
    doc.setFontSize(11);
    doc.text(`Repository: ${data?.repo || '-'}`, 14, 30);
    doc.text(`Candidate: ${candidateName || '-'}`, 14, 37);
    doc.text(`Interviewer: ${interviewerName || '-'}`, 14, 44);
    doc.text(`Role: ${roleApplied || '-'}`, 14, 51);
    doc.text(`Overall Score: ${overall.percent}%  (${overall.rated}/${overall.total} rated)`, 14, 58);

    const rows: string[][] = [];
    slides.forEach((slide) => {
      slide.questions.forEach((q) => {
        const sc = scores[q.id];
        rows.push([
          slide.title.length > 25 ? slide.title.slice(0, 22) + '…' : slide.title,
          q.category,
          q.question.length > 60 ? q.question.slice(0, 57) + '…' : q.question,
          sc?.rating || '-',
          sc?.note || '-',
        ]);
      });
    });

    autoTable(doc, {
      startY: 65,
      head: [['Slide', 'Category', 'Question', 'Rating', 'Note']],
      body: rows,
      styles: { fontSize: 8, cellPadding: 2 },
      headStyles: { fillColor: [51, 65, 85] },
      columnStyles: { 0: { cellWidth: 30 }, 1: { cellWidth: 25 }, 2: { cellWidth: 80 }, 3: { cellWidth: 20 }, 4: { cellWidth: 35 } },
    });

    doc.save(`hirelens-scorecard-${candidateName || 'candidate'}.pdf`);
  };

  const overall = computeOverallScore();
  const currentSlide = slides[slideIndex];

  // --- Rendering ---
  return (
    <div className="min-h-screen bg-canvas text-primary selection:bg-accent-yellow selection:text-[#141413]">

      {/* Navigation Bar */}
      <nav className="bg-sidebar/90 backdrop-blur-md sticky top-0 z-40 border-b border-subtle">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-accent-yellow text-[#141413] flex items-center justify-center font-bold border border-subtle shadow-sm">
              HL
            </div>
            <span className="text-xl font-bold tracking-tight text-primary">HireLens</span>
          </div>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1 bg-card border border-subtle p-1 rounded-xl">
              <button
                onClick={() => setActiveTab('dashboard')}
                className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-all ${activeTab === 'dashboard' ? 'bg-btn-primary text-btn-primary-text shadow-sm' : 'text-secondary hover:text-primary'
                  }`}
              >
                Dashboard
              </button>
              <button
                onClick={() => setActiveTab('account')}
                className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-all ${activeTab === 'account' ? 'bg-btn-primary text-btn-primary-text shadow-sm' : 'text-secondary hover:text-primary'
                  }`}
              >
                Account
              </button>
              <button
                onClick={() => setActiveTab('admin')}
                className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-all flex items-center gap-1.5 ${activeTab === 'admin' ? 'bg-btn-primary text-btn-primary-text shadow-sm' : 'text-secondary hover:text-primary'
                  }`}
              >
                Admin
                {isAdmin && <span className="w-2 h-2 rounded-full bg-success-dot"></span>}
              </button>
            </div>
            <ThemeToggle />
          </div>
        </div>
      </nav>

      <main className="max-w-5xl mx-auto px-4 py-10 md:py-16">

        {/* --- ADMIN TAB --- */}
        {activeTab === 'admin' && (
          <div className="max-w-xl mx-auto space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
            <header className="mb-6">
              <h1 className="text-3xl md:text-4xl font-extrabold text-primary tracking-tight mb-2">HireLens Admin Panel</h1>
              <p className="text-secondary">Sign in as administrator to unlock unlimited repository reviews.</p>
            </header>

            {!isAdmin ? (
              <form onSubmit={handleAdminLogin} className="bg-card border border-subtle rounded-3xl p-6 md:p-8 shadow-sm space-y-5">
                {!adminConfigured && (
                  <div className="px-4 py-3 bg-[#F9E491] text-[#1A1917] rounded-xl text-sm font-medium">
                    <code>ADMIN_PASSWORD</code> is not set in <code>.env.local</code> yet. Add it and restart the server to sign in.
                  </div>
                )}

                <div>
                  <label htmlFor="adminUsername" className="block text-xs font-semibold text-secondary mb-1.5 uppercase">
                    Admin Username
                  </label>
                  <input
                    id="adminUsername"
                    type="text"
                    value={adminUsername}
                    onChange={(e) => setAdminUsername(e.target.value)}
                    placeholder="admin"
                    className="w-full px-4 py-3 bg-sidebar border border-subtle rounded-xl text-primary placeholder:text-secondary focus:outline-none focus:ring-2 focus:ring-accent-yellow transition-all"
                    required
                  />
                </div>

                <div>
                  <label htmlFor="adminPassword" className="block text-xs font-semibold text-secondary mb-1.5 uppercase">
                    Admin Password
                  </label>
                  <input
                    id="adminPassword"
                    type="password"
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    placeholder="Enter admin password"
                    className="w-full px-4 py-3 bg-sidebar border border-subtle rounded-xl text-primary placeholder:text-secondary focus:outline-none focus:ring-2 focus:ring-accent-yellow transition-all"
                    required
                  />
                </div>

                {adminError && (
                  <div className="px-4 py-3 bg-[#F5B7B1] text-[#1A1917] rounded-xl text-sm font-medium">
                    {adminError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={adminLoading}
                  className="w-full px-6 py-3.5 bg-btn-primary text-btn-primary-text hover:opacity-90 disabled:opacity-50 rounded-xl font-bold shadow-[0_3px_0_0_var(--accent-yellow)] transition-all"
                >
                  {adminLoading ? 'Signing in...' : 'Sign in as Admin'}
                </button>
              </form>
            ) : (
              <div className="bg-card border border-subtle rounded-3xl p-6 md:p-8 shadow-sm space-y-6">
                <div className="flex items-center justify-between flex-wrap gap-4">
                  <div>
                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-success-bg border border-success-border text-primary text-sm font-semibold mb-2">
                      <span className="w-2 h-2 rounded-full bg-success-dot"></span>
                      Admin Session Active
                    </div>
                    <h2 className="text-2xl font-bold text-primary">Unlimited Repository Access</h2>
                    <p className="text-secondary text-sm mt-1">
                      Daily free-tier limit ({FREE_TIER_LIMIT}/day) is bypassed for your session.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-3 pt-4 border-t border-subtle">
                  <button
                    onClick={() => setActiveTab('dashboard')}
                    className="px-5 py-2.5 bg-btn-primary text-btn-primary-text hover:opacity-90 rounded-xl text-sm font-bold shadow-[0_3px_0_0_var(--accent-yellow)] transition-all"
                  >
                    Open Dashboard
                  </button>
                  <button
                    onClick={resetLocalUsage}
                    className="px-4 py-2.5 bg-sidebar hover:bg-dropzone text-primary text-sm font-medium rounded-xl border border-subtle transition-all"
                  >
                    Reset Local User Counter
                  </button>
                  <button
                    onClick={handleAdminLogout}
                    className="px-4 py-2.5 bg-sidebar hover:bg-[#F5B7B1] hover:text-[#1A1917] text-secondary text-sm font-medium rounded-xl border border-subtle transition-all"
                  >
                    Sign Out
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* --- ACCOUNT TAB --- */}
        {activeTab === 'account' && (
          <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
            <header className="mb-8">
              <h1 className="text-3xl md:text-4xl font-extrabold text-primary tracking-tight mb-2">Account Overview</h1>
              <p className="text-secondary">Manage your profile and HireLens subscription.</p>
            </header>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {/* Profile Card */}
              <div className="bg-card border border-subtle rounded-2xl p-6 md:col-span-2 shadow-sm">
                <div className="flex items-start gap-5">
                  <div className="w-20 h-20 rounded-full bg-[#B7C4FF] text-[#1A1917] flex items-center justify-center text-2xl font-bold shadow-sm">
                    JD
                  </div>
                  <div>
                    <h2 className="text-2xl font-bold text-primary mb-1">Jane Doe</h2>
                    <p className="text-secondary mb-4">jane.doe@example.com</p>
                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-success-bg border border-success-border text-primary text-sm font-medium">
                      <span className="w-2 h-2 rounded-full bg-success-dot"></span> Free Tier Active
                    </div>
                  </div>
                </div>
              </div>

              {/* Usage Stats Card */}
              <div className="bg-card border border-subtle rounded-2xl p-6 flex flex-col justify-between shadow-sm">
                <div>
                  <h3 className="text-lg font-semibold text-primary mb-1">Daily Usage</h3>
                  <p className="text-secondary text-sm mb-4">Analyses reset at midnight.</p>
                </div>
                <div>
                  <div className="flex items-end justify-between mb-2">
                    <span className="text-4xl font-black text-primary">{usage.count}</span>
                    <span className="text-secondary font-medium pb-1">/ {FREE_TIER_LIMIT} used</span>
                  </div>
                  <div className="w-full h-2 bg-sidebar rounded-full overflow-hidden border border-subtle">
                    <div
                      className="h-full bg-accent-yellow rounded-full transition-all duration-500"
                      style={{ width: `${Math.min((usage.count / FREE_TIER_LIMIT) * 100, 100)}%` }}
                    ></div>
                  </div>
                </div>
              </div>
            </div>

            {/* Subscription Section */}
            <div className="bg-sidebar border border-subtle rounded-2xl p-8 mt-8 relative overflow-hidden">
              <div className="relative z-10">
                <h3 className="text-2xl font-bold text-primary mb-2">Upgrade to Pro</h3>
                <p className="text-secondary max-w-lg mb-6 leading-relaxed">
                  Unlock unlimited repository analyses, advanced interview templates, export to Jira/Notion, and team collaboration features.
                </p>
                <button className="px-6 py-3 bg-btn-primary text-btn-primary-text font-bold rounded-xl shadow-[0_3px_0_0_var(--accent-yellow)] hover:opacity-90 transition-all">
                  View Pricing Plans
                </button>
              </div>
            </div>
          </div>
        )}

        {/* --- DASHBOARD TAB --- */}
        {activeTab === 'dashboard' && (
          <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
            {/* Header */}
            <header className="text-center mb-12">
              <div className="mb-4 inline-flex items-center gap-2 px-4 py-1.5 bg-success-bg rounded-full border border-success-border">
                <span className="flex h-2 w-2 rounded-full bg-success-dot"></span>
                <span className="text-xs font-semibold text-primary uppercase tracking-widest">AI Interview Copilot</span>
              </div>
              <h1 className="text-5xl md:text-7xl font-extrabold text-primary tracking-tighter mb-4">
                Walk through <span className="inline-block bg-accent-yellow text-[#141413] px-3 py-0.5 rounded-xl">Code.</span>
              </h1>
              <p className="text-secondary text-lg md:text-xl max-w-2xl mx-auto font-medium leading-relaxed">
                Generate highly specific interview questions from any GitHub repository using AI. Uncover real engineering skills.
              </p>
            </header>

            {/* Mode Switcher */}
            <div className="flex justify-center mb-8">
              <div className="inline-flex items-center gap-1 bg-card border border-subtle p-1.5 rounded-2xl shadow-sm">
                <button
                  type="button"
                  onClick={() => setDashboardMode('resume')}
                  className={`px-5 py-2 rounded-xl text-sm font-semibold transition-all ${
                    dashboardMode === 'resume'
                      ? 'bg-btn-primary text-btn-primary-text shadow-sm'
                      : 'text-secondary hover:text-primary'
                  }`}
                >
                  Resume + ATS Analyzer
                </button>
                <button
                  type="button"
                  onClick={() => setDashboardMode('github')}
                  className={`px-5 py-2 rounded-xl text-sm font-semibold transition-all ${
                    dashboardMode === 'github'
                      ? 'bg-btn-primary text-btn-primary-text shadow-sm'
                      : 'text-secondary hover:text-primary'
                  }`}
                >
                  Manual GitHub Repo
                </button>
              </div>
            </div>

            {dashboardMode === 'resume' && (
              <div className="mb-10">
                <ResumeAnalyzer
                  onInspectRepo={(url, ctx) => void analyzeRepository(url, ctx)}
                  onResumeAnalyzed={handleResumeAnalyzed}
                  inspectingRepoUrl={repoUrl}
                  isInspecting={loading}
                />
                {error && (
                  <div className="mt-6 px-5 py-4 bg-[#F5B7B1] border border-subtle rounded-xl text-[#1A1917] text-sm font-medium flex items-center gap-3">
                    <svg className="w-5 h-5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                    {error}
                  </div>
                )}
              </div>
            )}

            {/* Input Section (Manual GitHub Repo Mode) */}
            {dashboardMode === 'github' && (
            <section className="bg-dropzone border-2 border-dashed border-dropzone-border rounded-3xl p-6 md:p-8 mb-10 relative z-10">
              <div className="flex items-center gap-3 mb-5">
                <div className="w-10 h-10 rounded-xl bg-accent-yellow text-[#141413] -rotate-3 flex items-center justify-center shadow-sm shrink-0">
                  <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22" />
                  </svg>
                </div>
                <div>
                  <label htmlFor="repoUrl" className="block text-sm font-semibold text-primary">
                    GitHub Repository URL
                  </label>
                  <p className="text-xs text-secondary">Paste any public repository link to generate line-specific questions</p>
                </div>
              </div>

              <div className="mb-5">
                <input
                  id="repoUrl"
                  type="text"
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                  placeholder="https://github.com/owner/repo"
                  className="w-full px-5 py-4 bg-card border border-subtle rounded-xl text-primary placeholder:text-secondary focus:outline-none focus:ring-2 focus:ring-accent-yellow transition-all"
                />
              </div>

              <div className="mb-6 flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-secondary uppercase tracking-wider mr-1">Try:</span>
                {EXAMPLE_REPOS.map((ex) => (
                  <button
                    key={ex.label}
                    onClick={() => setRepoUrl(ex.url)}
                    className="px-3 py-1.5 bg-card hover:bg-sidebar border border-subtle rounded-lg text-xs text-primary font-medium transition-all"
                    disabled={loading}
                  >
                    {ex.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
                <button
                  onClick={handleAnalyze}
                  disabled={loading || (!isAdmin && usage.count >= FREE_TIER_LIMIT)}
                  className="w-full sm:w-auto px-8 py-3.5 bg-btn-primary text-btn-primary-text hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed rounded-xl font-bold shadow-[0_3px_0_0_var(--accent-yellow)] transition-all"
                >
                  {loading ? (
                    <span className="flex items-center gap-2">
                      <svg className="animate-spin -ml-1 mr-2 h-4 w-4" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                      Analyzing Repo...
                    </span>
                  ) : 'Generate Questions'}
                </button>
                {isAdmin ? (
                  <div className="text-sm font-semibold text-primary bg-success-bg px-4 py-2 rounded-lg border border-success-border flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-success-dot"></span>
                    Admin Mode: Unlimited analyses
                  </div>
                ) : (
                  <div className="text-sm font-medium text-secondary bg-card px-4 py-2 rounded-lg border border-subtle">
                    Analyses today: <span className="text-primary font-bold">{usage.count}</span> / {FREE_TIER_LIMIT}
                  </div>
                )}
              </div>

              {error && (
                <div className="mt-6 px-5 py-4 bg-[#F5B7B1] border border-subtle rounded-xl text-[#1A1917] text-sm font-medium flex items-center gap-3">
                  <svg className="w-5 h-5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                  {error}
                </div>
              )}
            </section>
            )}

            {/* Results Section */}
            {slides.length > 0 && currentSlide && (
              <section ref={resultsRef} className="space-y-6 mt-12">
                {/* Slide Header */}
                <div className="bg-card border border-subtle rounded-3xl p-6 md:p-8 flex flex-col md:flex-row justify-between items-start md:items-center gap-6 shadow-sm">
                  <div>
                    <div className="inline-flex items-center gap-2 mb-3 px-3 py-1 rounded-lg bg-accent-yellow text-[#141413] text-xs font-bold uppercase tracking-wider">
                      Slide {slideIndex + 1} of {slides.length}
                    </div>
                    <h2 className="text-2xl md:text-3xl font-bold text-primary break-all leading-tight">
                      {currentSlide.title}
                    </h2>
                  </div>
                  <div className="bg-sidebar px-4 py-3 rounded-xl border border-subtle">
                    <div className="text-secondary text-xs uppercase tracking-widest font-semibold mb-1">
                      {data?.repo ? 'Target Repo' : 'Source'}
                    </div>
                    <div className="text-accent-link font-mono text-sm font-medium">
                      {data?.repo || 'Resume Analysis'}
                    </div>
                  </div>
                </div>

                {/* Questions */}
                {currentSlide.questions.map((q) => {
                  const ans = showAnswers[q.id];
                  const noteOpen = showNotes[q.id];
                  const sc = scores[q.id] || { rating: null, note: '' };
                  const hasNote = !!sc.note;

                  const categoryBadgeClass =
                    q.category === 'Code Logic'
                      ? 'bg-[#B7C4FF] text-[#1A1917]'
                      : q.category === 'Project Logic'
                        ? 'bg-[#B2E8C8] text-[#1A1917]'
                        : q.category === 'Documentation'
                          ? 'bg-[#F9E491] text-[#1A1917]'
                          : 'bg-[#F5B7B1] text-[#1A1917]';

                  return (
                    <article key={q.id} className="bg-card border border-subtle rounded-3xl p-6 md:p-8 transition-all shadow-sm group">
                      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={`px-3 py-1 text-xs font-bold rounded-lg uppercase tracking-wider ${categoryBadgeClass}`}>
                            {q.category}
                          </span>
                          <span className="text-xs text-secondary font-mono bg-sidebar border border-subtle px-2 py-1 rounded-lg">[{q.tag}]</span>
                          {q.lineNumber && (
                            <span className="text-xs text-[#1A1917] font-mono font-semibold bg-[#B2E8C8] px-2 py-1 rounded-lg">
                              Line {q.lineNumber}
                            </span>
                          )}
                          {q.topic && (
                            <span className="text-xs text-[#1A1917] font-medium bg-[#B7C4FF] px-2.5 py-1 rounded-lg">
                              {q.topic}
                            </span>
                          )}
                          {q.difficulty && (
                            <span
                              className={`text-xs text-[#1A1917] font-bold px-2.5 py-1 rounded-lg ${
                                q.difficulty === 'Easy'
                                  ? 'bg-[#B2E8C8]'
                                  : q.difficulty === 'Medium'
                                    ? 'bg-[#F9E491]'
                                    : 'bg-[#F5B7B1]'
                              }`}
                            >
                              {q.difficulty}
                            </span>
                          )}
                        </div>
                        <button
                          onClick={() => copyQA(q)}
                          className="px-3 py-1.5 bg-sidebar hover:bg-dropzone text-primary text-xs font-medium rounded-lg border border-subtle transition-all opacity-80 group-hover:opacity-100"
                        >
                          Copy Q&A
                        </button>
                      </div>

                      <p className="text-primary text-lg leading-relaxed mb-6 font-medium">{q.question}</p>

                      {q.snippet && (
                        <div className="mb-6 rounded-xl overflow-hidden border border-subtle bg-sidebar">
                          <div className="bg-card px-4 py-2 border-b border-subtle text-xs text-secondary font-mono flex items-center gap-2">
                            <div className="flex gap-1.5">
                              <div className="w-2.5 h-2.5 rounded-full bg-[#F5B7B1]"></div>
                              <div className="w-2.5 h-2.5 rounded-full bg-[#F9E491]"></div>
                              <div className="w-2.5 h-2.5 rounded-full bg-[#B2E8C8]"></div>
                            </div>
                            <span className="ml-2">{currentSlide.fileName || 'snippet'}</span>
                          </div>
                          <pre className="p-4 text-sm text-primary overflow-x-auto font-mono">
                            <code>{q.snippet}</code>
                          </pre>
                        </div>
                      )}

                      <div className="flex flex-wrap gap-3">
                        <button
                          onClick={() => toggleAnswer(q.id)}
                          className="px-4 py-2 bg-sidebar hover:bg-dropzone text-primary text-sm font-medium rounded-xl border border-subtle transition-all"
                        >
                          {ans ? 'Hide Answer' : 'Show Answer'}
                        </button>
                        <button
                          onClick={() => toggleNote(q.id)}
                          className={`px-4 py-2 text-sm font-medium rounded-xl border transition-all ${hasNote
                            ? 'bg-success-bg text-primary border-success-border'
                            : 'bg-sidebar hover:bg-dropzone text-primary border-subtle'
                            }`}
                        >
                          {noteOpen ? 'Hide Note' : hasNote ? 'Edit Note' : 'Add Note'}
                        </button>
                      </div>

                      {ans && (
                        <div className="mt-4 bg-dropzone border border-subtle rounded-xl p-5">
                          <p className="text-primary text-base leading-relaxed">
                            {q.answer || '(No answer provided by AI)'}
                          </p>
                        </div>
                      )}

                      {!noteOpen && (
                        <div className="flex flex-wrap gap-2 mt-6 pt-6 border-t border-subtle">
                          {RATINGS.map((r) => (
                            <button
                              key={r}
                              onClick={() => setRating(q.id, r)}
                              className={`px-4 py-2 text-xs font-semibold rounded-lg transition-all border ${sc.rating === r
                                ? 'bg-btn-primary text-btn-primary-text border-btn-primary shadow-sm'
                                : 'bg-sidebar text-secondary border-subtle hover:text-primary'
                                }`}
                            >
                              {r}
                            </button>
                          ))}
                        </div>
                      )}

                      {noteOpen && (
                        <textarea
                          value={sc.note}
                          onChange={(e) => setNote(q.id, e.target.value)}
                          placeholder="Type interviewer notes here..."
                          rows={3}
                          className="w-full mt-4 px-4 py-3 bg-sidebar border border-subtle focus:ring-2 focus:ring-accent-yellow rounded-xl text-sm text-primary placeholder:text-secondary focus:outline-none transition-all"
                        />
                      )}
                    </article>
                  );
                })}

                {/* Slide Nav */}
                <div className="bg-card border border-subtle rounded-2xl p-4 flex items-center justify-between">
                  <button
                    onClick={() => setSlideIndex((i) => Math.max(0, i - 1))}
                    disabled={slideIndex === 0}
                    className="px-5 py-2.5 bg-sidebar hover:bg-dropzone disabled:opacity-30 disabled:cursor-not-allowed border border-subtle rounded-xl text-sm text-primary transition-all font-medium"
                  >
                    ← Previous
                  </button>
                  <span className="text-sm text-secondary font-medium">
                    {slideIndex + 1} / {slides.length}
                  </span>
                  <button
                    onClick={() => setSlideIndex((i) => Math.min(slides.length - 1, i + 1))}
                    disabled={slideIndex === slides.length - 1}
                    className="px-5 py-2.5 bg-sidebar hover:bg-dropzone disabled:opacity-30 disabled:cursor-not-allowed border border-subtle rounded-xl text-sm text-primary transition-all font-medium"
                  >
                    Next →
                  </button>
                </div>

                {/* Scorecard Summary Board */}
                <div className="bg-card border border-subtle rounded-3xl p-6 md:p-8 mt-12 relative overflow-hidden shadow-sm">
                  <div className="relative z-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-6 mb-8">
                    <div>
                      <p className="text-xs font-bold text-accent-link uppercase tracking-widest mb-2">Overall Interview Score</p>
                      <div className="flex items-baseline gap-3">
                        <span className="text-6xl font-black text-primary">{overall.percent}%</span>
                        <span className="text-sm text-secondary font-medium bg-sidebar border border-subtle px-2.5 py-1 rounded-md">
                          {overall.rated}/{overall.total} rated
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button onClick={() => setShowSummary((v) => !v)} className="px-4 py-2 bg-sidebar hover:bg-dropzone text-primary text-sm font-medium rounded-xl border border-subtle transition-all">
                        {showSummary ? 'Hide Summary' : 'Show Summary'}
                      </button>
                      <button onClick={downloadScreenshot} className="px-4 py-2 bg-sidebar hover:bg-dropzone text-primary text-sm font-medium rounded-xl border border-subtle transition-all">
                        Screenshot
                      </button>
                      <button onClick={copyScorecard} className="px-4 py-2 bg-sidebar hover:bg-dropzone text-primary text-sm font-medium rounded-xl border border-subtle transition-all">
                        Copy Text
                      </button>
                      <button onClick={copyJSON} className="px-4 py-2 bg-sidebar hover:bg-dropzone text-primary text-sm font-medium rounded-xl border border-subtle transition-all">
                        Copy JSON
                      </button>
                      <button onClick={clearAllScores} className="px-4 py-2 bg-sidebar hover:bg-[#F5B7B1] hover:text-[#1A1917] text-secondary text-sm font-medium rounded-xl border border-subtle transition-all">
                        Clear Scores
                      </button>
                      <button onClick={() => setShowScorecardModal(true)} className="px-5 py-2 bg-btn-primary text-btn-primary-text hover:opacity-90 text-sm font-bold rounded-xl shadow-[0_3px_0_0_var(--accent-yellow)] transition-all">
                        Export PDF
                      </button>
                    </div>
                  </div>

                  {showSummary && (
                    <div className="overflow-x-auto rounded-xl border border-subtle bg-sidebar">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-card border-b border-subtle text-secondary">
                          <tr>
                            <th className="px-4 py-3 font-semibold">Slide</th>
                            <th className="px-4 py-3 font-semibold">Category</th>
                            <th className="px-4 py-3 font-semibold">Question Snippet</th>
                            <th className="px-4 py-3 font-semibold">Rating</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-subtle">
                          {slides.flatMap((s) =>
                            s.questions.map((q) => {
                              const sc = scores[q.id];
                              return (
                                <tr key={q.id} className="hover:bg-card/60 transition-colors">
                                  <td className="px-4 py-3 text-secondary font-mono text-xs whitespace-nowrap">{s.title.substring(0, 20)}</td>
                                  <td className="px-4 py-3 text-accent-link font-medium">{q.category}</td>
                                  <td className="px-4 py-3 text-primary">{q.question.substring(0, 50)}...</td>
                                  <td className="px-4 py-3 text-primary font-semibold">{sc?.rating || '-'}</td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </section>
            )}
          </div>
        )}
      </main>

      {/* PDF Modal */}
      {showScorecardModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-card rounded-3xl p-8 max-w-md w-full border border-subtle shadow-2xl animate-in fade-in zoom-in-95 duration-200">
            <h3 className="text-2xl font-bold text-primary mb-6">Generate PDF Scorecard</h3>
            <div className="space-y-4 mb-8">
              <div>
                <label className="block text-xs font-semibold text-secondary mb-1.5 uppercase">Candidate Name</label>
                <input type="text" value={candidateName} onChange={(e) => setCandidateName(e.target.value)} className="w-full px-4 py-2.5 bg-sidebar border border-subtle rounded-xl text-primary placeholder:text-secondary focus:outline-none focus:ring-2 focus:ring-accent-yellow transition-all" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-secondary mb-1.5 uppercase">Interviewer Name</label>
                <input type="text" value={interviewerName} onChange={(e) => setInterviewerName(e.target.value)} className="w-full px-4 py-2.5 bg-sidebar border border-subtle rounded-xl text-primary placeholder:text-secondary focus:outline-none focus:ring-2 focus:ring-accent-yellow transition-all" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-secondary mb-1.5 uppercase">Role</label>
                <input type="text" value={roleApplied} onChange={(e) => setRoleApplied(e.target.value)} className="w-full px-4 py-2.5 bg-sidebar border border-subtle rounded-xl text-primary placeholder:text-secondary focus:outline-none focus:ring-2 focus:ring-accent-yellow transition-all" />
              </div>
            </div>
            <div className="flex gap-3">
              <button onClick={() => setShowScorecardModal(false)} className="flex-1 px-4 py-2.5 bg-sidebar hover:bg-dropzone text-primary font-medium rounded-xl transition-all border border-subtle">Cancel</button>
              <button onClick={generatePDF} className="flex-1 px-4 py-2.5 bg-btn-primary text-btn-primary-text hover:opacity-90 font-bold rounded-xl shadow-[0_3px_0_0_var(--accent-yellow)] transition-all">Download PDF</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
