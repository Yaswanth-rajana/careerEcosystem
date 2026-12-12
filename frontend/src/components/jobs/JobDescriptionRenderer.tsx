'use client';

import React, { useMemo } from 'react';
import { normalizeJobDescription } from '@backend/services/jobs/jobDescriptionNormalizer';
import { cn } from '@/lib/utils';

interface JobDescriptionRendererProps {
  description?: string | null;
  className?: string;
}

/**
 * CONTUNITY.COM — Job Description Renderer
 *
 * Safely renders job descriptions from any source (Greenhouse, Lever, or plain text):
 * - Sanitizes untrusted ATS HTML through an explicit allowlist (p, strong, b, em, i, u, ul, ol, li, h1-h6, br, a, blockquote).
 * - Enforces safe URL protocols (http, https, mailto) on all links with rel="noopener noreferrer".
 * - Strips all scripts, styles, iframes, and inline event handlers.
 * - Converts plain-text descriptions into structured paragraphs, bold headings, and bullet lists.
 * - Applies beautiful, readable typography with responsive layout and proper line/paragraph spacing.
 */
export const JobDescriptionRenderer: React.FC<JobDescriptionRendererProps> = ({
  description,
  className,
}) => {
  const sanitizedHtml = useMemo(() => {
    if (!description || !description.trim()) {
      return '';
    }
    return normalizeJobDescription(description);
  }, [description]);

  if (!sanitizedHtml) {
    return (
      <p className="text-sm text-slate-500 italic">
        No detailed description provided for this opportunity.
      </p>
    );
  }

  return (
    <div
      className={cn('job-description-content', className)}
      dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
    />
  );
};
