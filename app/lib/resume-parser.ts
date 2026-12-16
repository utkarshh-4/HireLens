import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';

export const MAX_RESUME_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

export class ResumeParseError extends Error {
  status: number;
  constructor(message: string, status: number = 400) {
    super(message);
    this.name = 'ResumeParseError';
    this.status = status;
  }
}

export interface ExtractedLinks {
  githubRepos: string[];
  githubProfiles: string[];
}

export interface ParsedResume {
  text: string;
  extractedLinks: ExtractedLinks;
}

const RESERVED_GITHUB_PATHS = new Set([
  'settings',
  'topics',
  'explore',
  'trending',
  'collections',
  'events',
  'sponsors',
  'about',
  'pricing',
  'features',
  'security',
  'login',
  'signup',
  'join',
  'orgs',
  'marketplace',
  'apps',
  'notifications',
  'pulls',
  'issues',
  'codespaces',
  'search',
  'site',
  'customer-stories',
  'enterprise',
]);

const GITHUB_URL_REGEX =
  /(?:https?:\/\/)?(?:www\.)?github\.com\/[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_./?%&=+#-]*)?/gi;

export function getResumeExtension(filename: string): 'pdf' | 'docx' | null {
  const lower = filename.toLowerCase().trim();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.docx')) return 'docx';
  return null;
}

/**
 * Normalize, deduplicate, and split GitHub URLs into repositories and user profiles.
 */
export function extractAndClassifyGitHubLinks(
  plainText: string,
  hyperlinkUrls: string[]
): ExtractedLinks {
  const candidates: string[] = [...hyperlinkUrls];

  const textMatches = plainText.match(GITHUB_URL_REGEX);
  if (textMatches) {
    candidates.push(...textMatches);
  }

  const repoMap = new Map<string, string>();
  const profileMap = new Map<string, string>();

  for (const rawCandidate of candidates) {
    const cleaned = rawCandidate.trim().replace(/[),.;:!?]+$/, '');
    if (!cleaned) continue;

    const withProtocol = /^https?:\/\//i.test(cleaned)
      ? cleaned
      : `https://${cleaned}`;

    let parsed: URL;
    try {
      parsed = new URL(withProtocol);
    } catch {
      continue;
    }

    const host = parsed.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') {
      continue;
    }

    const segments = parsed.pathname
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);

    if (segments.length === 0) continue;

    const first = segments[0];
    if (RESERVED_GITHUB_PATHS.has(first.toLowerCase())) continue;

    if (segments.length >= 2) {
      const owner = first;
      const repo = segments[1].replace(/\.git$/i, '');
      if (!/^[a-zA-Z0-9_.-]+$/.test(owner) || !/^[a-zA-Z0-9_.-]+$/.test(repo)) {
        continue;
      }
      const canonical = `https://github.com/${owner}/${repo}`;
      const key = canonical.toLowerCase();
      if (!repoMap.has(key)) {
        repoMap.set(key, canonical);
      }
    } else if (/^[a-zA-Z0-9-]+$/.test(first)) {
      const canonical = `https://github.com/${first}`;
      const key = canonical.toLowerCase();
      if (!profileMap.has(key)) {
        profileMap.set(key, canonical);
      }
    }
  }

  return {
    githubRepos: Array.from(repoMap.values()),
    githubProfiles: Array.from(profileMap.values()),
  };
}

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
    try {
      const page = await pdf.getPage(pageNum);
      const annotations = (await page.getAnnotations()) as Array<{
        subtype?: string;
        url?: string;
        unsafeUrl?: string;
      }>;
      for (const annot of annotations) {
        const uri = annot.url || annot.unsafeUrl;
        if (typeof uri === 'string' && uri.trim().length > 0) {
          hyperlinkUrls.push(uri.trim());
        }
      }
    } catch {
      // Continue extracting remaining pages if one page's annotations fail
    }
  }

  return {
    text: cleanText,
    extractedLinks: extractAndClassifyGitHubLinks(cleanText, hyperlinkUrls),
  };
}

async function parseDocxResume(buffer: Buffer): Promise<ParsedResume> {
  const [rawResult, htmlResult] = await Promise.all([
    mammoth.extractRawText({ buffer }),
    mammoth.convertToHtml({ buffer }),
  ]);

  const cleanText = (rawResult.value || '').trim();
  if (cleanText.replace(/\s+/g, '').length < 30) {
    throw new ResumeParseError(
      'Could not extract readable text from this DOCX file. The document appears to be empty.',
      400
    );
  }

  const hyperlinkUrls: string[] = [];
  const hrefRegex = /href=["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = hrefRegex.exec(htmlResult.value || '')) !== null) {
    if (match[1]) {
      hyperlinkUrls.push(match[1]);
    }
  }

  return {
    text: cleanText,
    extractedLinks: extractAndClassifyGitHubLinks(cleanText, hyperlinkUrls),
  };
}

export async function parseResumeFile(
  buffer: Buffer,
  filename: string
): Promise<ParsedResume> {
  const ext = getResumeExtension(filename);
  if (!ext) {
    throw new ResumeParseError(
      'Unsupported file format. Please upload a .pdf or .docx resume.',
      400
    );
  }

  if (buffer.byteLength === 0) {
    throw new ResumeParseError('Uploaded resume file is empty.', 400);
  }

  if (buffer.byteLength > MAX_RESUME_SIZE_BYTES) {
    throw new ResumeParseError(
      'Resume file exceeds the 5 MB size limit.',
      400
    );
  }

  if (ext === 'pdf') {
    return parsePdfResume(buffer);
  }
  return parseDocxResume(buffer);
}
