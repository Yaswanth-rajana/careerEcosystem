/**
 * Confident Career Direction Classifier for PATHWAY.ECO.
 *
 * Rules:
 * 1. Strictly maps to the 10 PATHWAY.ECO career directions.
 * 2. Unrelated jobs (HR, Sales, Marketing, Legal, Finance, Design, non-tech) are REJECTED.
 * 3. Enforces a confidence threshold (min 0.60). Unconfident matches return null.
 */

export interface ClassificationResult {
  careerDirection: string; // Canonical slug (e.g. 'devops-engineer')
  confidence: number;
  matchedKeywords: string[];
}

export const CANONICAL_CAREER_DIRECTIONS: Record<string, { slug: string; title: string }> = {
  'cloud-engineer': { slug: 'cloud-engineer', title: 'Cloud Engineer' },
  'devops-engineer': { slug: 'devops-engineer', title: 'DevOps Engineer' },
  'site-reliability-engineer': { slug: 'site-reliability-engineer', title: 'Site Reliability Engineer' },
  'virtualization-engineer': { slug: 'virtualization-engineer', title: 'Virtualization Engineer' },
  'server-engineer': { slug: 'server-engineer', title: 'Server Engineer' },
  'network-security-engineer': { slug: 'network-security-engineer', title: 'Network & Security Engineer' },
  'backup-storage-engineer': { slug: 'backup-storage-engineer', title: 'Backup & Storage Engineer' },
  'it-infrastructure-engineer': { slug: 'it-infrastructure-engineer', title: 'IT Infrastructure Engineer' },
  'microsoft-administrator': { slug: 'microsoft-administrator', title: 'Microsoft Administrator' },
  'it-service-management': { slug: 'it-service-management', title: 'IT Service Management' },
};

interface CareerDirectionRule {
  slug: string;
  titleKeywords: string[];
  secondaryKeywords: string[];
  negativeKeywords?: string[];
}

const UNRELATED_JOB_TITLE_PATTERNS = [
  /\b(account executive|account manager|sales|bdr|sdr|business development)\b/i,
  /\b(recruiter|talent acquisition|hr|hrbp|human resources|people operations)\b/i,
  /\b(finance|accounting|accounts payable|controller|tax|audit|cfo)\b/i,
  /\b(legal|counsel|attorney|compliance officer)\b/i,
  /\b(product designer|ui\/ux|ux designer|visual designer|graphic designer)\b/i,
  /\b(copywriter|content writer|creative director|marketing|seo|growth manager)\b/i,
  /\b(collections manager|store manager|operations lead - logistics|debt management|debt recovery|aftermarket business|retail collections)\b/i,
];

const CAREER_RULES: CareerDirectionRule[] = [
  {
    slug: 'cloud-engineer',
    titleKeywords: [
      'cloud engineer', 'cloud architect', 'aws engineer', 'azure engineer',
      'gcp engineer', 'cloud platform engineer', 'cloud infrastructure',
      'cloud operations', 'cloud support', 'cloud backend', 'cloud software engineer',
      'cloud ai engineer', 'cloud development',
    ],
    secondaryKeywords: [
      'aws', 'azure', 'gcp', 'amazon web services', 'microsoft azure',
      'ec2', 's3', 'vpc', 'iam', 'cloudformation', 'cloud architecture',
    ],
  },
  {
    slug: 'devops-engineer',
    titleKeywords: [
      'devops', 'devops engineer', 'build and release', 'release engineer',
      'platform engineer', 'ci/cd engineer', 'devsecops',
    ],
    secondaryKeywords: [
      'docker', 'kubernetes', 'k8s', 'terraform', 'ansible', 'helm',
      'jenkins', 'gitlab ci', 'github actions', 'argo', 'gitops',
    ],
  },
  {
    slug: 'site-reliability-engineer',
    titleKeywords: [
      'site reliability', 'sre', 'reliability engineer', 'systems reliability',
      'observability engineer', 'monitoring engineer',
    ],
    secondaryKeywords: [
      'prometheus', 'grafana', 'datadog', 'dynatrace', 'opentelemetry',
      'slo', 'sli', 'incident management', 'chaos engineering', 'alertmanager',
    ],
  },
  {
    slug: 'virtualization-engineer',
    titleKeywords: [
      'virtualization', 'vmware engineer', 'vmware administrator',
      'virtual infrastructure', 'esxi engineer', 'hyper-v administrator',
      'vmware', 'vsphere', 'vcenter', 'vsan', 'citrix', 'virtual desktop',
      'azure virtual desktop', 'avd', 'vdi',
    ],
    secondaryKeywords: [
      'vmware', 'esxi', 'vcenter', 'vmotion', 'hyper-v', 'vsphere',
      'nutanix', 'kvm', 'virtual machine',
    ],
  },
  {
    slug: 'server-engineer',
    titleKeywords: [
      'server engineer', 'server administrator', 'linux administrator',
      'windows server administrator', 'systems engineer - server',
      'linux system engineer', 'server operations', 'server support',
      'servers rds', 'noc l3 engineer - server', 'systems engineer (windows)',
      'servers hardware', 'server hardware', 'exchange server',
    ],
    secondaryKeywords: [
      'linux', 'redhat', 'rhel', 'centos', 'ubuntu server',
      'windows server', 'active directory', 'powershell', 'bash', 'ldap',
    ],
  },
  {
    slug: 'network-security-engineer',
    titleKeywords: [
      'network engineer', 'network & security', 'network security engineer',
      'firewall engineer', 'infosec engineer', 'security infrastructure',
      'cisco engineer', 'network administrator', 'cloud security', 'security engineer',
      'infra security', 'cyber security engineer', 'infosec', 'network security',
      'network ops engineer', 'network operations engineer',
      'cloud networking & network security',
    ],
    secondaryKeywords: [
      'firewall', 'palo alto', 'fortinet', 'cisco', 'ccna', 'ccnp',
      'bgp', 'ospf', 'vpn', 'ips/ids', 'sd-wan', 'switch', 'router',
    ],
  },
  {
    slug: 'backup-storage-engineer',
    titleKeywords: [
      'storage engineer', 'backup engineer', 'backup & storage',
      'san administrator', 'storage administrator', 'data protection engineer',
      'storage & san', 'san engineer', 'backup and storage', 'storage specialist',
      'systems engineer - storage', 'software engineer - storage',
      'development engineer - storage', 'migration engineer - storage',
      'storage ai engineer', 'storage & automation', 'storage and system',
      'storage l3', 'mainframe storage',
    ],
    secondaryKeywords: [
      'san', 'nas', 'netapp', 'dell emc', 'veeam', 'commvault',
      'pure storage', 'iscsi', 'fibre channel', 'raid', 'dr simulation',
    ],
  },
  {
    slug: 'it-infrastructure-engineer',
    titleKeywords: [
      'it infrastructure', 'infrastructure engineer', 'infrastructure specialist',
      'datacenter engineer', 'systems administrator', 'sysadmin',
      'it operations engineer', 'infrastructure solutions',
      'data centre engineering operations', 'staff engineer - infrastructure',
      'core infrastructure engineer',
    ],
    secondaryKeywords: [
      'datacenter', 'hardware provisioning', 'rack and stack',
      'infrastructure monitoring', 'system administration', 'it infrastructure',
    ],
  },
  {
    slug: 'microsoft-administrator',
    titleKeywords: [
      'microsoft administrator', 'm365 administrator', 'office 365 administrator',
      'azure ad administrator', 'entra id administrator', 'exchange administrator',
      'intune administrator', 'active directory', 'windows administrator',
      'azure administrator', 'azure admin', 'microsoft systems administrator',
      'microsoft 365', 'office 365', 'm365',
      'microsoft windows system administrator', 'microsoft fabric',
      'digital workplace administrator',
    ],
    secondaryKeywords: [
      'm365', 'office 365', 'azure ad', 'entra id', 'intune', 'exchange online',
      'powershell', 'sccm', 'sharepoint admin',
    ],
  },
  {
    slug: 'it-service-management',
    titleKeywords: [
      'itsm', 'it service management', 'servicenow administrator',
      'service desk lead', 'incident manager', 'change manager',
      'problem manager', 'itil specialist', 'service delivery manager',
      'release management, servicenow', 'service management specialist',
      'service management',
    ],
    secondaryKeywords: [
      'servicenow', 'itil', 'incident management', 'change management',
      'remedy', 'jira service desk', 'sla', 'service catalog',
    ],
  },
];

export class CareerDirectionClassifier {
  /**
   * Classifies a job posting into one of the 10 PATHWAY.ECO career directions.
   *
   * @param title Raw job title
   * @param description Raw job description / requirements
   * @param skills Array of extracted skill keywords
   * @returns ClassificationResult if confident (>= 0.60), otherwise null
   */
  static classify(
    title: string,
    description: string = '',
    skills: string[] = []
  ): ClassificationResult | null {
    if (!title) return null;

    const lowerTitle = title.toLowerCase().trim();
    const lowerDesc = description.toLowerCase();
    const lowerSkills = skills.map((s) => s.toLowerCase());

    // 1. Immediate rejection of explicitly unrelated business roles
    for (const pattern of UNRELATED_JOB_TITLE_PATTERNS) {
      if (pattern.test(lowerTitle)) {
        return null;
      }
    }

    let bestMatch: ClassificationResult | null = null;
    let highestScore = 0;

    for (const rule of CAREER_RULES) {
      let score = 0;
      const matched: string[] = [];

      // Check title keywords (Strongest weight: up to 0.70)
      for (const tk of rule.titleKeywords) {
        if (lowerTitle.includes(tk)) {
          score += 0.70;
          matched.push(`title:${tk}`);
          break; // Count highest title match once
        }
      }

      // Check skills & secondary keywords (weight: up to 0.40)
      let secMatches = 0;
      for (const sk of rule.secondaryKeywords) {
        const inSkills = lowerSkills.some((s) => s.includes(sk) || sk.includes(s));
        const inTitle = lowerTitle.includes(sk);
        const inDesc = lowerDesc.includes(sk);

        if (inSkills || inTitle || inDesc) {
          secMatches++;
          matched.push(sk);
          if (secMatches <= 4) {
            score += 0.10;
          }
        }
      }

      // Normalize score between 0.0 and 1.0
      const finalScore = Math.min(1.0, score);

      if (finalScore > highestScore) {
        highestScore = finalScore;
        bestMatch = {
          careerDirection: rule.slug,
          confidence: Math.round(finalScore * 100) / 100,
          matchedKeywords: matched,
        };
      }
    }

    // Enforce strict confidence threshold: At least 0.60
    if (bestMatch && bestMatch.confidence >= 0.60) {
      return bestMatch;
    }

    return null;
  }

  /**
   * Converts any input (display title, slug, or variation) into its canonical DB slug.
   * Returns null if unmapped.
   */
  static toCanonicalSlug(input?: string | null): string | null {
    if (!input || typeof input !== 'string') return null;
    const trimmed = input.trim().toLowerCase();

    // Direct slug match
    if (CANONICAL_CAREER_DIRECTIONS[trimmed]) {
      return trimmed;
    }

    // Match against display titles or normalized strings
    for (const [slug, meta] of Object.entries(CANONICAL_CAREER_DIRECTIONS)) {
      if (meta.title.toLowerCase() === trimmed) {
        return slug;
      }
      const simplifiedMeta = meta.title.toLowerCase().replace(/&/g, 'and').replace(/\s+/g, '-');
      const simplifiedInput = trimmed.replace(/&/g, 'and').replace(/\s+/g, '-');
      if (simplifiedMeta === simplifiedInput) {
        return slug;
      }
    }

    return null;
  }

  /**
   * Formats a canonical slug (or title) into its official human-readable display title.
   */
  static toDisplayTitle(slugOrTitle?: string | null): string {
    if (!slugOrTitle || typeof slugOrTitle !== 'string') return '';
    const slug = this.toCanonicalSlug(slugOrTitle);
    if (slug && CANONICAL_CAREER_DIRECTIONS[slug]) {
      return CANONICAL_CAREER_DIRECTIONS[slug].title;
    }
    return slugOrTitle
      .split(/[-_\s]+/)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
      .join(' ');
  }
}
