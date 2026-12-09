'use client';

import { useState, useEffect, useRef, useCallback, useMemo, useSyncExternalStore } from 'react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import html2canvas from 'html2canvas';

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
  category: 'Code Logic' | 'Project Logic' | 'Documentation' | 'Generic';
  lineNumber: number | null;
  question: string;
  answer: string;
  snippet?: string;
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
const FREE_TIER_KEY = 'codewalk_usage';
const SCORES_KEY = 'codewalk_scores';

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

      out.push({
        id: `${prefix}:${tag}-${out.length}`,
        tag,
        category,
        lineNumber,
        question: questionText.trim(),
        answer,
        snippet,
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
  window.addEventListener('codewalk-storage', callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener('codewalk-storage', callback);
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
  window.dispatchEvent(new Event('codewalk-storage'));
}

// --- Main Page Component ---
export default function Home() {
  const [activeTab, setActiveTab] = useState<'dashboard' | 'account'>('dashboard');

  // --- Dashboard State ---
  const [repoUrl, setRepoUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<AnalyzeResponse | null>(null);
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
    if (!data) return [];
    const fileSlides: SlideData[] = data.files.map((f) => ({
      title: f.fileName,
      fileName: f.fileName,
      questions: parseQuestions(f.questions, f.codeSnapshots, f.fileName),
    }));

    const finalQs: ParsedQuestion[] = [
      ...parseQuestions(data.readmeQuestions, [], 'readme'),
      ...parseQuestions(data.genericQuestions, [], 'generic'),
    ];
    if (finalQs.length > 0) {
      fileSlides.push({ title: 'Documentation & Domain', questions: finalQs });
    }
    return fileSlides;
  }, [data]);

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
  const handleAnalyze = useCallback(async () => {
    setError(null);
    if (!repoUrl.trim()) {
      setError('Please enter a GitHub repository URL');
      return;
    }
    if (usage.count >= FREE_TIER_LIMIT) {
      setError(`Daily limit reached (${FREE_TIER_LIMIT}/day). Try again tomorrow.`);
      return;
    }
    setLoading(true);
    setData(null);
    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoUrl: repoUrl.trim() }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        const detail = Array.isArray(json.warnings) && json.warnings.length > 0
          ? ` (${json.warnings[0]})`
          : '';
        throw new Error((json.error || 'Analysis failed') + detail);
      }
      setData(json);
      setSlideIndex(0);
      const today = new Date().toISOString().slice(0, 10);
      const next = { count: usage.count + 1, date: today };
      try {
        localStorage.setItem(FREE_TIER_KEY, JSON.stringify(next));
        notifyStorageChange();
      } catch { }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Analysis failed');
    } finally {
      setLoading(false);
    }
  }, [repoUrl, usage]);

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
      link.download = `codewalk-${data?.repo.replace('/', '-') || 'report'}.png`;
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
    const text = `CodeWalk Scorecard — ${data?.repo || ''}\n\n${lines.join('\n')}`;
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
    doc.text('CodeWalk Interview Scorecard', 14, 20);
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

    doc.save(`codewalk-scorecard-${candidateName || 'candidate'}.pdf`);
  };

  const overall = computeOverallScore();
  const currentSlide = slides[slideIndex];

  // --- Rendering ---
  return (
    <div className="min-h-screen text-slate-100 selection:bg-cyan-900/50">

      {/* Navigation Bar */}
      <nav className="glass sticky top-0 z-40 border-b border-white/5">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-cyan-500 to-blue-600 flex items-center justify-center font-bold text-white shadow-lg shadow-cyan-500/20">
              CW
            </div>
            <span className="text-xl font-bold tracking-tight text-white">CodeWalk</span>
          </div>
          <div className="flex items-center gap-1 bg-white/5 p-1 rounded-xl">
            <button
              onClick={() => setActiveTab('dashboard')}
              className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-all ${activeTab === 'dashboard' ? 'bg-white/10 text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'
                }`}
            >
              Dashboard
            </button>
            <button
              onClick={() => setActiveTab('account')}
              className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-all ${activeTab === 'account' ? 'bg-white/10 text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'
                }`}
            >
              Account
            </button>
          </div>
        </div>
      </nav>

      <main className="max-w-5xl mx-auto px-4 py-10 md:py-16">

        {/* --- ACCOUNT TAB --- */}
        {activeTab === 'account' && (
          <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
            <header className="mb-8">
              <h1 className="text-3xl md:text-4xl font-extrabold text-white tracking-tight mb-2">Account Overview</h1>
              <p className="text-slate-400">Manage your profile and CodeWalk subscription.</p>
            </header>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {/* Profile Card */}
              <div className="glass-card rounded-2xl p-6 md:col-span-2">
                <div className="flex items-start gap-5">
                  <div className="w-20 h-20 rounded-full bg-gradient-to-br from-indigo-500 to-purple-600 flex items-center justify-center text-2xl font-bold text-white shadow-lg">
                    JD
                  </div>
                  <div>
                    <h2 className="text-2xl font-bold text-white mb-1">Jane Doe</h2>
                    <p className="text-slate-400 mb-4">jane.doe@example.com</p>
                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-sm font-medium">
                      <span className="w-2 h-2 rounded-full bg-emerald-500"></span> Free Tier Active
                    </div>
                  </div>
                </div>
              </div>

              {/* Usage Stats Card */}
              <div className="glass-card rounded-2xl p-6 flex flex-col justify-between">
                <div>
                  <h3 className="text-lg font-semibold text-white mb-1">Daily Usage</h3>
                  <p className="text-slate-400 text-sm mb-4">Analyses reset at midnight.</p>
                </div>
                <div>
                  <div className="flex items-end justify-between mb-2">
                    <span className="text-4xl font-black text-cyan-400">{usage.count}</span>
                    <span className="text-slate-500 font-medium pb-1">/ {FREE_TIER_LIMIT} used</span>
                  </div>
                  <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-cyan-400 to-blue-500 rounded-full transition-all duration-500"
                      style={{ width: `${Math.min((usage.count / FREE_TIER_LIMIT) * 100, 100)}%` }}
                    ></div>
                  </div>
                </div>
              </div>
            </div>

            {/* Subscription Section */}
            <div className="glass-panel rounded-2xl p-8 mt-8 border border-cyan-500/20 relative overflow-hidden">
              <div className="absolute top-0 right-0 p-8 opacity-10">
                <svg className="w-32 h-32 text-cyan-400" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2L15.09 8.26L22 9.27L17 14.14L18.18 21.02L12 17.77L5.82 21.02L7 14.14L2 9.27L8.91 8.26L12 2Z"></path></svg>
              </div>
              <div className="relative z-10">
                <h3 className="text-2xl font-bold text-white mb-2">Upgrade to Pro</h3>
                <p className="text-slate-300 max-w-lg mb-6 leading-relaxed">
                  Unlock unlimited repository analyses, advanced interview templates, export to Jira/Notion, and team collaboration features.
                </p>
                <button className="px-6 py-3 bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-white font-bold rounded-xl shadow-lg shadow-cyan-500/25 transition-all transform hover:-translate-y-0.5">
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
              <div className="mb-4 inline-flex items-center gap-2 px-4 py-1.5 glass rounded-full border border-cyan-500/30">
                <span className="flex h-2 w-2 rounded-full bg-cyan-400 animate-pulse"></span>
                <span className="text-xs font-semibold text-cyan-300 uppercase tracking-widest">AI Interview Copilot</span>
              </div>
              <h1 className="text-5xl md:text-7xl font-extrabold text-white tracking-tighter mb-4 drop-shadow-lg">
                Walk through <span className="text-transparent bg-clip-text bg-gradient-to-r from-cyan-400 to-blue-500">Code.</span>
              </h1>
              <p className="text-slate-400 text-lg md:text-xl max-w-2xl mx-auto font-medium leading-relaxed">
                Generate highly specific interview questions from any GitHub repository using AI. Uncover real engineering skills.
              </p>
            </header>

            {/* Input Section */}
            <section className="glass-panel rounded-3xl p-6 md:p-8 mb-10 shadow-2xl shadow-black/50 relative z-10">
              <div className="mb-5">
                <label htmlFor="repoUrl" className="block text-sm font-medium text-slate-300 mb-3">
                  GitHub Repository URL
                </label>
                <div className="relative group">
                  <div className="absolute -inset-0.5 bg-gradient-to-r from-cyan-500 to-blue-500 rounded-xl blur opacity-30 group-hover:opacity-50 transition duration-500"></div>
                  <input
                    id="repoUrl"
                    type="text"
                    value={repoUrl}
                    onChange={(e) => setRepoUrl(e.target.value)}
                    placeholder="https://github.com/owner/repo"
                    className="relative w-full px-5 py-4 bg-slate-900 border border-slate-700 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400 transition-all shadow-inner"
                  />
                </div>
              </div>

              <div className="mb-6 flex flex-wrap items-center gap-3">
                <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Try:</span>
                {EXAMPLE_REPOS.map((ex) => (
                  <button
                    key={ex.label}
                    onClick={() => setRepoUrl(ex.url)}
                    className="px-3 py-1.5 glass hover:bg-white/10 border border-white/5 rounded-lg text-xs text-slate-300 hover:text-white transition-all shadow-sm"
                    disabled={loading}
                  >
                    {ex.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
                <button
                  onClick={handleAnalyze}
                  disabled={loading || usage.count >= FREE_TIER_LIMIT}
                  className="w-full sm:w-auto px-8 py-3.5 bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 disabled:from-slate-700 disabled:to-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed rounded-xl font-bold text-white shadow-lg shadow-cyan-500/20 hover:shadow-cyan-500/40 transition-all transform hover:-translate-y-0.5 active:translate-y-0"
                >
                  {loading ? (
                    <span className="flex items-center gap-2">
                      <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                      Analyzing Repo...
                    </span>
                  ) : 'Generate Questions'}
                </button>
                <div className="text-sm font-medium text-slate-400 glass px-4 py-2 rounded-lg border border-white/5">
                  Analyses today: <span className="text-cyan-400 font-bold">{usage.count}</span> / {FREE_TIER_LIMIT}
                </div>
              </div>

              {error && (
                <div className="mt-6 px-5 py-4 bg-red-500/10 border border-red-500/20 rounded-xl text-red-400 text-sm flex items-center gap-3">
                  <svg className="w-5 h-5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                  {error}
                </div>
              )}
            </section>

            {/* Results Section */}
            {data && slides.length > 0 && currentSlide && (
              <section ref={resultsRef} className="space-y-6 mt-12">
                {/* Slide Header */}
                <div className="glass-card rounded-3xl p-6 md:p-8 flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
                  <div>
                    <div className="inline-flex items-center gap-2 mb-3 px-3 py-1 rounded-lg bg-cyan-500/10 border border-cyan-500/20 text-cyan-400 text-xs font-bold uppercase tracking-wider">
                      Slide {slideIndex + 1} of {slides.length}
                    </div>
                    <h2 className="text-2xl md:text-3xl font-bold text-white break-all leading-tight">
                      {currentSlide.title}
                    </h2>
                  </div>
                  <div className="bg-slate-900/80 px-4 py-3 rounded-xl border border-white/5">
                    <div className="text-slate-500 text-xs uppercase tracking-widest font-semibold mb-1">Target Repo</div>
                    <div className="text-cyan-400 font-mono text-sm">{data.repo}</div>
                  </div>
                </div>

                {/* Questions */}
                {currentSlide.questions.map((q) => {
                  const ans = showAnswers[q.id];
                  const noteOpen = showNotes[q.id];
                  const sc = scores[q.id] || { rating: null, note: '' };
                  const hasNote = !!sc.note;

                  return (
                    <article key={q.id} className="glass-card rounded-3xl p-6 md:p-8 transition-all hover:border-cyan-500/30 group">
                      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="px-3 py-1 bg-cyan-500/10 text-cyan-400 border border-cyan-500/20 text-xs font-bold rounded-lg uppercase tracking-wider">
                            {q.category}
                          </span>
                          <span className="text-xs text-slate-400 font-mono bg-slate-800 px-2 py-1 rounded-lg">[{q.tag}]</span>
                          {q.lineNumber && (
                            <span className="text-xs text-emerald-400 font-mono font-semibold bg-emerald-500/10 px-2 py-1 rounded-lg border border-emerald-500/20">
                              Line {q.lineNumber}
                            </span>
                          )}
                        </div>
                        <button
                          onClick={() => copyQA(q)}
                          className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium rounded-lg border border-white/5 transition-all opacity-0 group-hover:opacity-100"
                        >
                          Copy Q&A
                        </button>
                      </div>

                      <p className="text-white text-lg leading-relaxed mb-6 font-medium">{q.question}</p>

                      {q.snippet && (
                        <div className="mb-6 rounded-xl overflow-hidden border border-white/10 bg-[#0d1117] shadow-inner">
                          <div className="bg-white/5 px-4 py-2 border-b border-white/5 text-xs text-slate-400 font-mono flex items-center gap-2">
                            <div className="flex gap-1.5">
                              <div className="w-2.5 h-2.5 rounded-full bg-red-500/80"></div>
                              <div className="w-2.5 h-2.5 rounded-full bg-yellow-500/80"></div>
                              <div className="w-2.5 h-2.5 rounded-full bg-emerald-500/80"></div>
                            </div>
                            <span className="ml-2">{currentSlide.fileName || 'snippet'}</span>
                          </div>
                          <pre className="p-4 text-sm text-slate-300 overflow-x-auto font-mono">
                            <code>{q.snippet}</code>
                          </pre>
                        </div>
                      )}

                      <div className="flex flex-wrap gap-3">
                        <button
                          onClick={() => toggleAnswer(q.id)}
                          className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white text-sm font-medium rounded-xl border border-white/5 transition-all"
                        >
                          {ans ? 'Hide Answer' : 'Show Answer'}
                        </button>
                        <button
                          onClick={() => toggleNote(q.id)}
                          className={`px-4 py-2 text-sm font-medium rounded-xl border transition-all ${hasNote
                            ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20 hover:bg-emerald-500/20'
                            : 'bg-slate-800 hover:bg-slate-700 text-white border-white/5'
                            }`}
                        >
                          {noteOpen ? 'Hide Note' : hasNote ? 'Edit Note' : 'Add Note'}
                        </button>
                      </div>

                      {ans && (
                        <div className="mt-4 bg-cyan-950/30 border border-cyan-900/50 rounded-xl p-5">
                          <p className="text-slate-300 text-base leading-relaxed">
                            {q.answer || '(No answer provided by AI)'}
                          </p>
                        </div>
                      )}

                      {!noteOpen && (
                        <div className="flex flex-wrap gap-2 mt-6 pt-6 border-t border-white/5">
                          {RATINGS.map((r) => (
                            <button
                              key={r}
                              onClick={() => setRating(q.id, r)}
                              className={`px-4 py-2 text-xs font-semibold rounded-lg transition-all border ${sc.rating === r
                                ? 'bg-cyan-500 text-white border-cyan-400 shadow-lg shadow-cyan-500/20'
                                : 'bg-slate-900 text-slate-400 border-slate-700 hover:bg-slate-800 hover:text-slate-200'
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
                          className="w-full mt-4 px-4 py-3 bg-slate-900/80 border border-slate-700 focus:border-cyan-500 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-cyan-500 transition-all shadow-inner"
                        />
                      )}
                    </article>
                  );
                })}

                {/* Slide Nav */}
                <div className="glass-panel rounded-2xl p-4 flex items-center justify-between">
                  <button
                    onClick={() => setSlideIndex((i) => Math.max(0, i - 1))}
                    disabled={slideIndex === 0}
                    className="px-5 py-2.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed border border-white/5 rounded-xl text-sm text-white transition-all font-medium"
                  >
                    ← Previous
                  </button>
                  <span className="text-sm text-slate-400 font-medium">
                    {slideIndex + 1} / {slides.length}
                  </span>
                  <button
                    onClick={() => setSlideIndex((i) => Math.min(slides.length - 1, i + 1))}
                    disabled={slideIndex === slides.length - 1}
                    className="px-5 py-2.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed border border-white/5 rounded-xl text-sm text-white transition-all font-medium"
                  >
                    Next →
                  </button>
                </div>

                {/* Scorecard Summary Board */}
                <div className="glass-card rounded-3xl p-6 md:p-8 mt-12 relative overflow-hidden">
                  {/* Decorative glow */}
                  <div className="absolute top-0 right-0 w-64 h-64 bg-cyan-500/10 rounded-full blur-3xl transform translate-x-1/2 -translate-y-1/2"></div>

                  <div className="relative z-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-6 mb-8">
                    <div>
                      <p className="text-xs font-bold text-cyan-400 uppercase tracking-widest mb-2">Overall Interview Score</p>
                      <div className="flex items-baseline gap-3">
                        <span className="text-6xl font-black text-white">{overall.percent}%</span>
                        <span className="text-sm text-slate-400 font-medium bg-white/5 px-2 py-1 rounded-md">
                          {overall.rated}/{overall.total} rated
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button onClick={() => setShowSummary((v) => !v)} className="px-4 py-2 bg-white/5 hover:bg-white/10 text-white text-sm font-medium rounded-xl border border-white/5 transition-all">
                        {showSummary ? 'Hide Summary' : 'Show Summary'}
                      </button>
                      <button onClick={downloadScreenshot} className="px-4 py-2 bg-white/5 hover:bg-white/10 text-white text-sm font-medium rounded-xl border border-white/5 transition-all">
                        Screenshot
                      </button>
                      <button onClick={copyScorecard} className="px-4 py-2 bg-white/5 hover:bg-white/10 text-white text-sm font-medium rounded-xl border border-white/5 transition-all">
                        Copy Text
                      </button>
                      <button onClick={copyJSON} className="px-4 py-2 bg-white/5 hover:bg-white/10 text-white text-sm font-medium rounded-xl border border-white/5 transition-all">
                        Copy JSON
                      </button>
                      <button onClick={clearAllScores} className="px-4 py-2 bg-white/5 hover:bg-red-500/20 text-slate-300 hover:text-red-300 text-sm font-medium rounded-xl border border-white/5 transition-all">
                        Clear Scores
                      </button>
                      <button onClick={() => setShowScorecardModal(true)} className="px-5 py-2 bg-cyan-500 hover:bg-cyan-400 text-white text-sm font-bold rounded-xl shadow-lg shadow-cyan-500/20 transition-all">
                        Export PDF
                      </button>
                    </div>
                  </div>

                  {showSummary && (
                    <div className="overflow-x-auto rounded-xl border border-white/10 bg-slate-900/50">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-white/5 border-b border-white/10 text-slate-300">
                          <tr>
                            <th className="px-4 py-3 font-semibold">Slide</th>
                            <th className="px-4 py-3 font-semibold">Category</th>
                            <th className="px-4 py-3 font-semibold">Question Snippet</th>
                            <th className="px-4 py-3 font-semibold">Rating</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/5">
                          {slides.flatMap((s) =>
                            s.questions.map((q) => {
                              const sc = scores[q.id];
                              return (
                                <tr key={q.id} className="hover:bg-white/5 transition-colors">
                                  <td className="px-4 py-3 text-slate-400 font-mono text-xs whitespace-nowrap">{s.title.substring(0, 20)}</td>
                                  <td className="px-4 py-3 text-cyan-400">{q.category}</td>
                                  <td className="px-4 py-3 text-slate-200">{q.question.substring(0, 50)}...</td>
                                  <td className="px-4 py-3 text-white font-medium">{sc?.rating || '-'}</td>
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
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="glass-card rounded-3xl p-8 max-w-md w-full border border-white/10 shadow-2xl animate-in fade-in zoom-in-95 duration-200">
            <h3 className="text-2xl font-bold text-white mb-6">Generate PDF Scorecard</h3>
            <div className="space-y-4 mb-8">
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5 uppercase">Candidate Name</label>
                <input type="text" value={candidateName} onChange={(e) => setCandidateName(e.target.value)} className="w-full px-4 py-2.5 bg-slate-900/80 border border-slate-700 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500 transition-all" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5 uppercase">Interviewer Name</label>
                <input type="text" value={interviewerName} onChange={(e) => setInterviewerName(e.target.value)} className="w-full px-4 py-2.5 bg-slate-900/80 border border-slate-700 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500 transition-all" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5 uppercase">Role</label>
                <input type="text" value={roleApplied} onChange={(e) => setRoleApplied(e.target.value)} className="w-full px-4 py-2.5 bg-slate-900/80 border border-slate-700 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500 transition-all" />
              </div>
            </div>
            <div className="flex gap-3">
              <button onClick={() => setShowScorecardModal(false)} className="flex-1 px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-white font-medium rounded-xl transition-all border border-white/5">Cancel</button>
              <button onClick={generatePDF} className="flex-1 px-4 py-2.5 bg-cyan-500 hover:bg-cyan-400 text-white font-bold rounded-xl shadow-lg shadow-cyan-500/20 transition-all">Download PDF</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
