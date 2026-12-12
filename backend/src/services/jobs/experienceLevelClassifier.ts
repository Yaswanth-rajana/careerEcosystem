/**
 * Experience Level Classifier for PATHWAY.ECO.
 *
 * Normalizes postings into the 8 required experience tiers:
 * - Internship
 * - Fresher
 * - Trainee
 * - Entry-level
 * - Junior
 * - Associate
 * - Mid-level
 * - Senior
 */

export class ExperienceLevelClassifier {
  /**
   * Evaluates job title, raw ATS experience hints, and description to categorize experience level.
   */
  static classify(
    title: string = '',
    rawLevelHint: string = '',
    descriptionSnippet: string = ''
  ): string {
    const combined = `${title} ${rawLevelHint} ${descriptionSnippet}`.toLowerCase();

    // 1. Internship
    if (/\b(intern|internship|summer intern|student program)\b/i.test(title) || /\binternship\b/i.test(rawLevelHint)) {
      return 'Internship';
    }

    // 2. Trainee
    if (/\b(trainee|apprentice|management trainee|graduate trainee|get)\b/i.test(title)) {
      return 'Trainee';
    }

    // 3. Fresher
    if (/\b(fresher|campus hire|college hire|entry level graduate)\b/i.test(combined)) {
      return 'Fresher';
    }

    // 4. Senior / Lead / Staff
    if (
      /\b(senior|lead|principal|staff|architect|director|head of|sr\.)\b/i.test(title) ||
      /\b(5\+|6\+|7\+|8\+|10\+|5 to [0-9]+|6 to [0-9]+)\s*(?:years|yrs)/i.test(combined)
    ) {
      return 'Senior';
    }

    // 5. Mid-level
    if (
      /\b(mid|mid-level|intermediate|software engineer ii|sre ii|devops ii)\b/i.test(title) ||
      /\b(3\+|4\+|3\s*[-–to]\s*5|3\s*[-–to]\s*6)\s*(?:years|yrs)/i.test(combined)
    ) {
      return 'Mid-level';
    }

    // 6. Associate
    if (
      /\b(associate|specialist|assistant)\b/i.test(title) ||
      /\b(2\+|1\s*[-–to]\s*3|2\s*[-–to]\s*4)\s*(?:years|yrs)/i.test(combined)
    ) {
      return 'Associate';
    }

    // 7. Junior
    if (
      /\b(junior|jr\.?|software engineer i|sre i|devops i)(?=\b|\s|$)/i.test(title) ||
      /\b(1\+|1\s*[-–to]\s*2)\s*(?:years|yrs)/i.test(combined)
    ) {
      return 'Junior';
    }

    // 8. Entry-level
    if (
      /\b(entry[- ]level|0\s*[-–to]\s*1|0\s*[-–to]\s*2)\s*(?:years|yrs)/i.test(combined)
    ) {
      return 'Entry-level';
    }

    // Default fallback based on title seniority
    if (/\bsenior\b/i.test(combined)) return 'Senior';
    if (/\bassociate\b/i.test(combined)) return 'Associate';

    // Safe general default
    return 'Mid-level';
  }
}
