import { NextRequest, NextResponse } from 'next/server';
import {
  MAX_RESUME_SIZE_BYTES,
  ResumeParseError,
  getResumeExtension,
  parseResumeFile,
} from '@/app/lib/resume-parser';
import { evaluateResumeWithGemini } from '@/app/lib/resume-ats';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  try {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json(
        { error: 'Request must be multipart/form-data containing resume and jobDescription.' },
        { status: 400 }
      );
    }

    const resumeEntry = formData.get('resume');
    const jobDescriptionEntry = formData.get('jobDescription');

    if (!(resumeEntry instanceof File)) {
      return NextResponse.json(
        { error: 'Missing required file field: resume (.pdf or .docx).' },
        { status: 400 }
      );
    }

    if (typeof jobDescriptionEntry !== 'string' || jobDescriptionEntry.trim().length === 0) {
      return NextResponse.json(
        { error: 'Missing or empty required field: jobDescription.' },
        { status: 400 }
      );
    }

    const ext = getResumeExtension(resumeEntry.name);
    if (!ext) {
      return NextResponse.json(
        { error: 'Invalid file type. Only .pdf and .docx resumes are supported.' },
        { status: 400 }
      );
    }

    if (resumeEntry.size === 0) {
      return NextResponse.json(
        { error: 'Uploaded resume file is empty.' },
        { status: 400 }
      );
    }

    if (resumeEntry.size > MAX_RESUME_SIZE_BYTES) {
      return NextResponse.json(
        { error: 'Resume file exceeds the 5 MB maximum size limit.' },
        { status: 400 }
      );
    }

    const arrayBuffer = await resumeEntry.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const parsedResume = await parseResumeFile(buffer, resumeEntry.name);
    const evaluation = await evaluateResumeWithGemini(
      parsedResume.text,
      jobDescriptionEntry.trim(),
      parsedResume.extractedLinks
    );

    return NextResponse.json(evaluation, { status: 200 });
  } catch (err) {
    if (err instanceof ResumeParseError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : 'Resume analysis failed.';
    const status = message.includes('GEMINI_API_KEY') ? 500 : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
