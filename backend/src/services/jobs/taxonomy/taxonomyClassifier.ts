/**
 * PATHWAY.ECO Jobs — Phase 2: Taxonomy Classifier Engine
 *
 * Multi-signal, taxonomy-aware job classification engine covering all 12 approved
 * categories and 74 approved specializations.
 *
 * Single Source of Truth: Uses authoritativeRegistry.ts and legacyCompatibilityMapper.ts.
 * Pure isolated logic — zero database dependencies, zero side-effects.
 */

import {
  APPROVED_CATEGORY_IDS,
  APPROVED_SPECIALIZATION_IDS,
  AUTHORITATIVE_SPECIALIZATIONS,
  getSpecializationById,
  getLegacyEquivalent,
} from './authoritativeRegistry';
import { CareerDirectionClassifier } from '../careerDirectionClassifier';

// ============================================================================
// Types & Interfaces
// ============================================================================

export interface TaxonomyClassifierInput {
  title: string;
  description?: string;
  skills?: string[];
  responsibilities?: string[];
  requirements?: string[];
}

export type ClassificationOutcome =
  | 'AUTO_CLASSIFIED'      // Confidence >= 0.70 & Margin >= 0.10
  | 'NEEDS_HUMAN_REVIEW'   // Confidence 0.50-0.69, or Near-Tie Margin < 0.10
  | 'LOW_CONFIDENCE';      // Confidence < 0.50 (insufficient evidence)

export interface SpecializationEvidence {
  specializationId: string;
  category: string;
  rawScore: number;
  titleScore: number;
  skillsScore: number;
  contextScore: number;
  penaltiesApplied: number;
  penaltyReasons: string[];
  matchedTitleKeywords: string[];
  matchedSkills: string[];
  matchedContextKeywords: string[];
}

export interface NearTieCandidateInfo {
  specializationId: string;
  category: string;
  rawScore: number;
  delta: number;
  evidence: SpecializationEvidence;
  qualifiedForSecondary: boolean;
}

export interface SpecializationScoreSummary {
  specializationId: string;
  category: string;
  score: number;
}

export interface TaxonomyClassificationResult {
  primaryCategory: string | null;
  primarySpecialization: string | null;
  secondarySpecializations: string[];
  confidence: number; // Rounded to 2 decimals for presentation
  status: ClassificationOutcome;
  explanation: string;
  legacyEquivalent: string | null;
  evidence: {
    primary: SpecializationEvidence | null;
    secondaries: SpecializationEvidence[];
    nearTieCandidate: NearTieCandidateInfo | null;
    topSpecializationScores: SpecializationScoreSummary[];
    allCategoryScores: Record<string, number>;
  };
}

// ============================================================================
// Specialization Definition for Classification
// ============================================================================

interface SpecializationRules {
  id: string;
  titleAnchors: string[];
  domainSkills: string[];
  contextKeywords: string[];
  exclusionPatterns?: RegExp[];
}

// Curated vocabularies across all 74 specializations
const SPECIALIZATION_RULES: Record<string, SpecializationRules> = {
  // --------------------------------------------------------------------------
  // Category 1: software-development
  // --------------------------------------------------------------------------
  'frontend-development': {
    id: 'frontend-development',
    titleAnchors: ['frontend', 'front end', 'front-end', 'ui developer', 'web developer', 'react developer', 'react.js developer', 'angular developer', 'vue developer'],
    domainSkills: ['react', 'react.js', 'reactjs', 'vue', 'angular', 'svelte', 'html5', 'css3', 'tailwind', 'next.js', 'redux', 'webpack', 'vite', 'javascript', 'typescript'],
    contextKeywords: ['dom', 'responsive design', 'single page application', 'spa', 'browser performance', 'ui components', 'css-in-js', 'user interface', 'web applications', 'frontend architecture', 'state management'],
    exclusionPatterns: [/\bbackend\b/i, /\bdata engineer\b/i, /\bdevops\b/i],
  },
  'backend-development': {
    id: 'backend-development',
    titleAnchors: ['backend', 'back end', 'back-end', 'server-side', 'api engineer', 'backend engineer'],
    domainSkills: ['express', 'spring boot', 'django', 'fastapi', 'nestjs', 'grpc', 'rest api', 'postgresql', 'redis', 'hibernate', 'microservices'],
    contextKeywords: ['api design', 'database optimization', 'orm', 'caching', 'server-side architecture', 'distributed systems', 'backend services', 'restful apis', 'scalable backend'],
    exclusionPatterns: [/\bfrontend\b/i, /\bdata engineer\b/i, /\bdata scientist\b/i, /\b(?:python|java|golang|go|node\.?js|\.net|c#)\s+(?:backend\s+)?(?:developer|engineer)\b/i],
  },
  'fullstack-development': {
    id: 'fullstack-development',
    titleAnchors: ['full stack', 'fullstack', 'full-stack', 'mern', 'mean stack'],
    domainSkills: ['react', 'node.js', 'typescript', 'postgresql', 'mongodb', 'express', 'next.js', 'rest api', 'full stack'],
    contextKeywords: ['end-to-end web', 'client and server', 'full lifecycle', 'frontend and backend', 'web applications', 'api integration', 'software development'],
  },
  'java-development': {
    id: 'java-development',
    titleAnchors: ['java developer', 'java engineer', 'core java', 'j2ee developer'],
    domainSkills: ['java', 'spring', 'spring boot', 'jvm', 'hibernate', 'maven', 'gradle', 'j2ee', 'jpa'],
    contextKeywords: ['enterprise java', 'garbage collection', 'multithreading java', 'spring cloud', 'microservices', 'rest apis', 'backend services'],
  },
  'python-development': {
    id: 'python-development',
    titleAnchors: ['python developer', 'python engineer', 'django developer', 'fastapi developer', 'python backend'],
    domainSkills: ['python', 'django', 'fastapi', 'flask', 'asyncio', 'celery', 'poetry', 'pydantic'],
    contextKeywords: ['pythonic', 'async python', 'python backend', 'virtualenv', 'rest apis', 'backend services', 'python applications', 'scalable systems'],
    exclusionPatterns: [/\bdata scientist\b/i, /\bmachine learning\b/i],
  },
  'nodejs-development': {
    id: 'nodejs-development',
    titleAnchors: ['node developer', 'nodejs developer', 'node.js engineer', 'node engineer'],
    domainSkills: ['node.js', 'nodejs', 'express', 'nestjs', 'fastify', 'typescript', 'npm', 'event loop'],
    contextKeywords: ['asynchronous programming', 'v8 engine', 'npm packages', 'streams'],
  },
  'dotnet-development': {
    id: 'dotnet-development',
    titleAnchors: ['.net developer', 'c# developer', 'dotnet engineer', 'asp.net developer'],
    domainSkills: ['.net', 'c#', 'asp.net', '.net core', 'entity framework', 'linq', 'wpf', 'wcf'],
    contextKeywords: ['clr', 'microsoft stack', 'c# backend', 'visual studio'],
  },
  'go-development': {
    id: 'go-development',
    titleAnchors: ['golang developer', 'go developer', 'golang engineer', 'go engineer'],
    domainSkills: ['golang', 'go', 'goroutines', 'channels', 'gin', 'echo', 'chi', 'grpc'],
    contextKeywords: ['concurrency in go', 'microservices in go', 'go runtime'],
  },
  'embedded-systems': {
    id: 'embedded-systems',
    titleAnchors: ['embedded engineer', 'firmware engineer', 'embedded software', 'embedded developer'],
    domainSkills: ['c', 'c++', 'embedded c', 'rtos', 'microcontroller', 'arm', 'firmware', 'i2c', 'spi', 'uart'],
    contextKeywords: ['hardware abstraction', 'board bring-up', 'device drivers', 'oscilloscope'],
  },
  'systems-programming': {
    id: 'systems-programming',
    titleAnchors: ['systems programmer', 'systems engineer', 'c++ developer', 'rust developer', 'kernel engineer'],
    domainSkills: ['c++', 'rust', 'c', 'posix', 'linux kernel', 'multithreading', 'memory management', 'compilers'],
    contextKeywords: ['low-level systems', 'zero-cost abstractions', 'concurrency', 'ipc', 'socket programming'],
  },

  // --------------------------------------------------------------------------
  // Category 2: ai-machine-learning
  // --------------------------------------------------------------------------
  'machine-learning-engineering': {
    id: 'machine-learning-engineering',
    titleAnchors: ['machine learning engineer', 'ml engineer', 'ai/ml engineer', 'ai ml engineer', 'machine learning developer'],
    domainSkills: ['machine learning', 'scikit-learn', 'xgboost', 'model serving', 'ml pipeline', 'feature engineering', 'lightgbm', 'pytorch', 'tensorflow'],
    contextKeywords: ['model training', 'feature store', 'hyperparameter tuning', 'prediction latency', 'machine learning models', 'production ml', 'ml systems'],
    exclusionPatterns: [/\bdeep learning\b/i, /\bcomputer vision\b/i, /\bnlp\b/i],
  },
  'deep-learning': {
    id: 'deep-learning',
    titleAnchors: ['deep learning engineer', 'deep learning scientist', 'neural networks engineer'],
    domainSkills: ['deep learning', 'pytorch', 'tensorflow', 'keras', 'cuda', 'cnn', 'rnn', 'transformers', 'tensorrt'],
    contextKeywords: ['gradient descent', 'backpropagation', 'gpu acceleration', 'neural architecture'],
  },
  'genai-llm-engineering': {
    id: 'genai-llm-engineering',
    titleAnchors: ['genai engineer', 'llm engineer', 'generative ai engineer', 'ai agent engineer', 'ai engineer'],
    domainSkills: ['generative ai', 'llm', 'langchain', 'llamaindex', 'rag', 'prompt engineering', 'vector database', 'fine-tuning', 'openai'],
    contextKeywords: ['hallucination reduction', 'embeddings', 'retrieval-augmented', 'context window', 'tokens', 'large language models', 'ai applications'],
  },
  'nlp-engineering': {
    id: 'nlp-engineering',
    titleAnchors: ['nlp engineer', 'natural language processing', 'speech scientist'],
    domainSkills: ['nlp', 'spacy', 'nltk', 'hugging face', 'bert', 'tokenization', 'text classification', 'named entity recognition'],
    contextKeywords: ['linguistic modeling', 'sentiment analysis', 'word embeddings', 'sequence-to-sequence'],
  },
  'computer-vision': {
    id: 'computer-vision',
    titleAnchors: ['computer vision engineer', 'cv engineer', 'vision scientist', 'image processing engineer'],
    domainSkills: ['computer vision', 'opencv', 'yolo', 'object detection', 'image segmentation', 'point clouds', 'ocr'],
    contextKeywords: ['visual feature extraction', 'camera calibration', 'bounding boxes', 'video streams'],
  },
  'mlops-engineering': {
    id: 'mlops-engineering',
    titleAnchors: ['mlops engineer', 'machine learning operations', 'ml platform engineer'],
    domainSkills: ['mlops', 'mlflow', 'kubeflow', 'weights & biases', 'dvc', 'triton', 'model registry', 'drift detection'],
    contextKeywords: ['model deployment pipeline', 'model monitoring', 'feature store governance', 'continuous training'],
  },
  'ai-research': {
    id: 'ai-research',
    titleAnchors: ['ai researcher', 'research scientist', 'machine learning researcher', 'ai algorithm scientist'],
    domainSkills: ['ai research', 'algorithm development', 'reinforcement learning', 'mathematical modeling', 'arxiv', 'novel architectures'],
    contextKeywords: ['theoretical machine learning', 'peer-reviewed papers', 'proof of concept', 'state-of-the-art'],
  },

  // --------------------------------------------------------------------------
  // Category 3: data-analytics
  // --------------------------------------------------------------------------
  'data-engineering': {
    id: 'data-engineering',
    titleAnchors: ['data engineer', 'lead data engineer', 'big data engineer', 'etl developer', 'data platform engineer', 'data pipeline engineer'],
    domainSkills: ['apache spark', 'airflow', 'dbt', 'etl', 'data pipeline', 'data pipelines', 'hadoop', 'snowflake', 'databricks', 'kafka'],
    contextKeywords: ['data ingestion', 'lakehouse', 'batch processing', 'data lake', 'pipeline orchestration', 'data processing', 'etl pipelines', 'data platform', 'data architecture'],
    exclusionPatterns: [/\bdata scientist\b/i, /\bdata analyst\b/i],
  },
  'data-science': {
    id: 'data-science',
    titleAnchors: ['data scientist', 'applied scientist', 'lead data scientist'],
    domainSkills: ['data science', 'predictive modeling', 'statistical analysis', 'pandas', 'numpy', 'jupyter', 'a/b testing'],
    contextKeywords: ['exploratory data analysis', 'hypothesis testing', 'statistical inference', 'business experiments'],
    exclusionPatterns: [/\bdata engineer\b/i, /\bdata analyst\b/i],
  },
  'data-analytics-reporting': {
    id: 'data-analytics-reporting',
    titleAnchors: ['data analyst', 'business data analyst', 'reporting analyst', 'product analyst'],
    domainSkills: ['data analytics', 'sql', 'excel', 'reporting', 'dashboards', 'kpis', 'data exploration'],
    contextKeywords: ['ad-hoc analysis', 'business metrics', 'executive presentations', 'stakeholder reporting'],
  },
  'business-intelligence': {
    id: 'business-intelligence',
    titleAnchors: ['bi engineer', 'bi developer', 'business intelligence developer', 'tableau developer', 'power bi developer'],
    domainSkills: ['tableau', 'power bi', 'looker', 'bi', 'dax', 'data modeling', 'star schema', 'qlik'],
    contextKeywords: ['dashboard development', 'data visualization', 'cube modeling', 'report automation'],
  },
  'big-data-engineering': {
    id: 'big-data-engineering',
    titleAnchors: ['big data developer', 'hadoop engineer', 'spark engineer', 'streaming data engineer'],
    domainSkills: ['hadoop', 'spark', 'flink', 'kafka', 'mapreduce', 'cassandra', 'hdfs', 'distributed computing'],
    contextKeywords: ['massive datasets', 'high-throughput streaming', 'terabytes', 'petabytes'],
  },
  'data-warehousing': {
    id: 'data-warehousing',
    titleAnchors: ['data warehouse engineer', 'dwh developer', 'data warehouse architect'],
    domainSkills: ['snowflake', 'bigquery', 'redshift', 'data warehousing', 'olap', 'dimensional modeling', 'teradata'],
    contextKeywords: ['schema design', 'slowly changing dimensions', 'fact and dimension tables', 'edw'],
  },
  'analytics-engineering': {
    id: 'analytics-engineering',
    titleAnchors: ['analytics engineer', 'analytics engineering lead'],
    domainSkills: ['dbt', 'sql transformation', 'analytics engineering', 'data modeling', 'semantic layer', 'fivetran'],
    contextKeywords: ['data transformation', 'metrics definition', 'version controlled sql', 'modularity'],
  },

  // --------------------------------------------------------------------------
  // Category 4: cloud-computing
  // --------------------------------------------------------------------------
  'cloud-infrastructure': {
    id: 'cloud-infrastructure',
    titleAnchors: ['cloud engineer', 'cloud infrastructure engineer', 'cloud systems engineer', 'cloud operations engineer', 'it infrastructure engineer', 'infrastructure engineer'],
    domainSkills: ['cloud infrastructure', 'terraform', 'cloudformation', 'vpc', 'subnets', 'iam', 'cloud networking', 'aws', 'azure', 'gcp'],
    contextKeywords: ['multi-cloud', 'hybrid cloud', 'cloud provisioning', 'infrastructure as code', 'cloud environments', 'cloud deployment', 'cloud operations', 'cloud security', 'auto scaling', 'high availability', 'load balancing'],
    exclusionPatterns: [/\b(?:aws|azure|gcp|google cloud)\s+(?:cloud\s+)?(?:engineer|architect|specialist)\b/i],
  },
  'cloud-architecture': {
    id: 'cloud-architecture',
    titleAnchors: ['cloud architect', 'enterprise cloud architect', 'solutions architect - cloud'],
    domainSkills: ['cloud architecture', 'well-architected framework', 'landing zones', 'cloud migration', 'high availability cloud'],
    contextKeywords: ['architectural blueprints', 'enterprise cloud strategy', 'multi-region resiliency', 'scalability', 'cloud architecture', 'cloud migration'],
  },
  'aws-cloud-engineering': {
    id: 'aws-cloud-engineering',
    titleAnchors: ['aws engineer', 'aws cloud engineer', 'aws architect', 'aws solutions engineer'],
    domainSkills: ['aws', 'amazon web services', 'ec2', 's3', 'ecs', 'eks', 'lambda', 'cloudfront', 'route53', 'rds', 'dynamodb', 'cdk'],
    contextKeywords: ['aws ecosystem', 'cloudwatch', 'iam roles', 'aws well-architected', 'aws infrastructure', 'aws environments'],
  },
  'azure-cloud-engineering': {
    id: 'azure-cloud-engineering',
    titleAnchors: ['azure engineer', 'azure cloud engineer', 'azure architect', 'azure cloud specialist'],
    domainSkills: ['azure', 'microsoft azure', 'azure vms', 'aks', 'azure functions', 'arm templates', 'bicep', 'azure devops'],
    contextKeywords: ['azure subscriptions', 'azure resource manager', 'azure vnet', 'azure monitor', 'azure infrastructure', 'azure cloud'],
    exclusionPatterns: [/\bm365\b/i, /\boffice 365\b/i, /\bintune\b/i],
  },
  'gcp-cloud-engineering': {
    id: 'gcp-cloud-engineering',
    titleAnchors: ['gcp engineer', 'google cloud engineer', 'gcp architect', 'google cloud platform engineer'],
    domainSkills: ['gcp', 'google cloud', 'gke', 'google cloud platform', 'cloud run', 'compute engine', 'bigquery', 'anthos'],
    contextKeywords: ['gcp projects', 'cloud spanner', 'google cloud networking', 'vpc peering', 'gcp infrastructure'],
  },
  'cloud-governance': {
    id: 'cloud-governance',
    titleAnchors: ['cloud governance', 'finops engineer', 'cloud cost engineer', 'cloud compliance analyst'],
    domainSkills: ['finops', 'cloud governance', 'cloud cost optimization', 'cspm', 'aws organizations', 'cloud tagging', 'compliance'],
    contextKeywords: ['cost allocation', 'cloud spend', 'governance policies', 'resource optimization'],
  },

  // --------------------------------------------------------------------------
  // Category 5: devops-sre
  // --------------------------------------------------------------------------
  'devops-engineering': {
    id: 'devops-engineering',
    titleAnchors: ['devops engineer', 'devops specialist', 'devops lead', 'devops architect'],
    domainSkills: ['devops', 'ci/cd', 'docker', 'kubernetes', 'jenkins', 'gitlab ci', 'github actions', 'terraform', 'ansible'],
    contextKeywords: ['pipeline automation', 'containerization', 'build pipeline', 'continuous delivery', 'ci/cd pipelines', 'continuous integration', 'deployment automation', 'infrastructure automation', 'configuration management', 'container orchestration', 'gitops'],
    exclusionPatterns: [/\bsre\b/i, /\bsite reliability\b/i],
  },
  'site-reliability-engineering': {
    id: 'site-reliability-engineering',
    titleAnchors: ['sre', 'site reliability engineer', 'site reliability lead', 'systems reliability engineer'],
    domainSkills: ['site reliability engineering', 'sre', 'slo', 'sli', 'error budgets', 'prometheus', 'grafana', 'pagerduty', 'chaos engineering'],
    contextKeywords: ['incident response', 'uptime', 'production reliability', 'post-mortems', 'mttr', 'service level objectives', 'high availability', 'on-call', 'root cause analysis', 'system reliability', 'capacity planning', 'monitoring and alerting'],
    exclusionPatterns: [/\bdevops engineer\b/i],
  },
  'platform-engineering': {
    id: 'platform-engineering',
    titleAnchors: ['platform engineer', 'internal platform engineer', 'developer platform engineer', 'infra platform engineer'],
    domainSkills: ['platform engineering', 'backstage', 'kubernetes operators', 'helm', 'argocd', 'internal developer platform', 'idp'],
    contextKeywords: ['developer experience', 'self-service infrastructure', 'golden paths', 'platform tooling', 'cloud platform', 'deployment automation', 'infrastructure automation'],
    exclusionPatterns: [/\bproduct manager\b/i, /\bproject manager\b/i, /\bprogram manager\b/i],
  },
  'build-release-engineering': {
    id: 'build-release-engineering',
    titleAnchors: ['build and release engineer', 'release engineer', 'build engineer'],
    domainSkills: ['build and release', 'maven', 'gradle', 'bazel', 'artifactory', 'nexus', 'release management', 'semantic versioning'],
    contextKeywords: ['build artifacts', 'release orchestration', 'branching strategy', 'packaging'],
  },
  'observability-engineering': {
    id: 'observability-engineering',
    titleAnchors: ['observability engineer', 'telemetry engineer', 'monitoring engineer'],
    domainSkills: ['observability', 'opentelemetry', 'datadog', 'new relic', 'dynatrace', 'distributed tracing', 'elk stack', 'splunk'],
    contextKeywords: ['metrics collection', 'log aggregation', 'trace propagation', 'alerting thresholds'],
  },
  'devsecops-engineering': {
    id: 'devsecops-engineering',
    titleAnchors: ['devsecops engineer', 'security automation engineer', 'cloud devsecops'],
    domainSkills: ['devsecops', 'trivy', 'snyk', 'sonarqube', 'container scanning', 'pipeline security', 'vault', 'sast'],
    contextKeywords: ['shift-left security', 'vulnerability scanning in ci/cd', 'automated compliance', 'secrets management'],
  },

  // --------------------------------------------------------------------------
  // Category 6: cybersecurity
  // --------------------------------------------------------------------------
  'soc-incident-response': {
    id: 'soc-incident-response',
    titleAnchors: ['soc analyst', 'incident response engineer', 'security operations center', 'threat responder', 'soc lead', 'cybersecurity analyst', 'cyber security analyst', 'security analyst'],
    domainSkills: ['soc', 'incident response', 'siem', 'splunk', 'qradar', 'threat hunting', 'edr', 'crowdstrike', 'malware triage', 'cybersecurity'],
    contextKeywords: ['alert triage', 'security incidents', 'playbooks', 'forensic analysis', 'containment', 'security monitoring', 'threat detection', 'security operations', 'vulnerability assessment'],
    exclusionPatterns: [/\bnetwork engineer\b/i, /\bfirewall engineer\b/i],
  },
  'penetration-testing': {
    id: 'penetration-testing',
    titleAnchors: ['penetration tester', 'pentester', 'ethical hacker', 'red team engineer'],
    domainSkills: ['penetration testing', 'burp suite', 'metasploit', 'kali linux', 'ethical hacking', 'red teaming', 'oscp'],
    contextKeywords: ['vulnerability exploitation', 'privilege escalation', 'proof of concept exploits', 'penetration testing report'],
  },
  'application-security': {
    id: 'application-security',
    titleAnchors: ['application security engineer', 'appsec engineer', 'product security engineer'],
    domainSkills: ['application security', 'appsec', 'owasp', 'threat modeling', 'code review', 'secure sdlc', 'sast', 'dast'],
    contextKeywords: ['secure coding practices', 'vulnerability remediation', 'owasp top 10', 'software composition analysis'],
  },
  'infosec-governance': {
    id: 'infosec-governance',
    titleAnchors: ['information security analyst', 'grc analyst', 'infosec governance', 'cybersecurity compliance'],
    domainSkills: ['grc', 'iso 27001', 'soc 2', 'compliance', 'security audit', 'risk assessment', 'gdpr', 'security policy'],
    contextKeywords: ['risk management', 'audit controls', 'governance frameworks', 'compliance posture'],
  },
  'identity-access-management': {
    id: 'identity-access-management',
    titleAnchors: ['iam engineer', 'identity and access management', 'iam architect', 'pam engineer'],
    domainSkills: ['iam', 'okta', 'ping identity', 'cyberark', 'pam', 'saml', 'oauth2', 'oidc', 'directory services'],
    contextKeywords: ['single sign-on', 'sso', 'access governance', 'privileged access', 'mfa'],
  },
  'threat-intelligence': {
    id: 'threat-intelligence',
    titleAnchors: ['threat intelligence analyst', 'threat researcher', 'vulnerability management analyst'],
    domainSkills: ['threat intelligence', 'mitre att&ck', 'cve', 'vulnerability management', 'cti', 'threat feeds', 'iocs'],
    contextKeywords: ['threat actor profiling', 'adversary tactics', 'vulnerability prioritization', 'threat landscape'],
  },

  // --------------------------------------------------------------------------
  // Category 7: networking-infrastructure
  // --------------------------------------------------------------------------
  'network-engineering': {
    id: 'network-engineering',
    titleAnchors: ['network engineer', 'network architect', 'network administrator', 'cisco engineer'],
    domainSkills: ['networking', 'cisco', 'routing', 'switching', 'bgp', 'ospf', 'ccna', 'ccnp', 'vlan', 'sd-wan', 'wan'],
    contextKeywords: ['network topology', 'packet routing', 'core network', 'switches and routers', 'network infrastructure', 'routing and switching', 'network troubleshooting', 'lan/wan', 'network monitoring'],
    exclusionPatterns: [/\bfirewall\b/i, /\bperimeter security\b/i],
  },
  'network-security': {
    id: 'network-security',
    titleAnchors: ['network security engineer', 'firewall engineer', 'perimeter security engineer'],
    domainSkills: ['network security', 'firewall', 'palo alto', 'fortinet', 'check point', 'vpn', 'ips/ids', 'perimeter security'],
    contextKeywords: ['firewall policies', 'vpn tunnels', 'intrusion prevention', 'perimeter defense', 'network security', 'threat prevention', 'zero trust', 'vpn connectivity', 'packet inspection'],
    exclusionPatterns: [/\bsoc\b/i, /\bincident response\b/i],
  },
  'datacenter-operations': {
    id: 'datacenter-operations',
    titleAnchors: ['datacenter engineer', 'data center technician', 'hardware operations engineer'],
    domainSkills: ['datacenter', 'hardware provisioning', 'rack and stack', 'cabling', 'server maintenance', 'ipmi', 'pdu'],
    contextKeywords: ['data center facilities', 'server racks', 'power distribution', 'cooling systems', 'server hardware', 'datacenter operations'],
  },
  'linux-systems-administration': {
    id: 'linux-systems-administration',
    titleAnchors: ['linux administrator', 'linux systems administrator', 'linux system administrator', 'linux engineer', 'linux sysadmin', 'unix administrator', 'linux systems engineer', 'server engineer'],
    domainSkills: ['linux', 'sysadmin', 'redhat', 'rhel', 'ubuntu', 'centos', 'bash', 'systemd', 'kernel tuning', 'lvm'],
    contextKeywords: ['linux server administration', 'package management', 'shell scripting', 'cron jobs', 'server provisioning', 'patch management', 'system hardening', 'server maintenance', 'operating system'],
  },
  'windows-administration': {
    id: 'windows-administration',
    titleAnchors: ['windows administrator', 'windows systems administrator', 'windows server engineer', 'active directory administrator'],
    domainSkills: ['windows server', 'active directory', 'group policy', 'powershell', 'dns', 'dhcp', 'hyper-v'],
    contextKeywords: ['domain controller', 'active directory forest', 'windows patching', 'gpo', 'server administration', 'windows server', 'server infrastructure', 'patch management', 'server hardening'],
  },
  'virtualization-engineering': {
    id: 'virtualization-engineering',
    titleAnchors: ['virtualization engineer', 'vmware engineer', 'vmware administrator'],
    domainSkills: ['virtualization', 'vmware', 'vsphere', 'esxi', 'vcenter', 'nsx', 'hyper-v', 'nutanix', 'kvm'],
    contextKeywords: ['virtual machines', 'vm provisioning', 'host clusters', 'virtual storage', 'virtual infrastructure', 'hypervisor', 'vmotion', 'live migration', 'virtual desktop', 'vdi'],
  },

  // --------------------------------------------------------------------------
  // Category 8: database-storage
  // --------------------------------------------------------------------------
  'sql-database-administration': {
    id: 'sql-database-administration',
    titleAnchors: ['database administrator', 'sql dba', 'oracle dba', 'postgresql dba', 'mysql dba'],
    domainSkills: ['dba', 'postgresql', 'mysql', 'oracle db', 'sql server', 'database administration', 'indexing', 'replication'],
    contextKeywords: ['query optimization', 'backup and recovery', 'database clustering', 'deadlock resolution'],
  },
  'nosql-database-administration': {
    id: 'nosql-database-administration',
    titleAnchors: ['nosql dba', 'mongodb administrator', 'cassandra administrator'],
    domainSkills: ['mongodb', 'cassandra', 'redis', 'dynamodb', 'couchbase', 'nosql', 'sharding', 'replica sets'],
    contextKeywords: ['document stores', 'distributed data stores', 'sharded clusters', 'data partitions'],
  },
  'database-reliability-engineering': {
    id: 'database-reliability-engineering',
    titleAnchors: ['dbre', 'database reliability engineer', 'data infrastructure reliability'],
    domainSkills: ['dbre', 'database automation', 'vitess', 'cockroachdb', 'high availability db', 'database failover'],
    contextKeywords: ['database observability', 'automated schema migrations', 'zero-downtime failover'],
  },
  'enterprise-storage-engineering': {
    id: 'enterprise-storage-engineering',
    titleAnchors: ['storage engineer', 'storage administrator', 'san administrator', 'storage specialist'],
    domainSkills: ['storage', 'san', 'nas', 'netapp', 'dell emc', 'pure storage', 'fibre channel', 'iscsi', 'storage arrays'],
    contextKeywords: ['storage provisioning', 'lun allocation', 'storage tiering', 'fabric switches', 'storage administration', 'block storage', 'object storage', 'storage capacity', 'san/nas'],
  },
  'backup-disaster-recovery': {
    id: 'backup-disaster-recovery',
    titleAnchors: ['backup engineer', 'backup administrator', 'disaster recovery engineer', 'dr engineer'],
    domainSkills: ['backup', 'disaster recovery', 'veeam', 'commvault', 'cohesity', 'rubrik', 'dr simulation'],
    contextKeywords: ['backup retention', 'recovery point objective', 'rpo', 'rto', 'dr site failover', 'backup and recovery', 'backup infrastructure', 'data protection', 'business continuity', 'restore testing'],
  },

  // --------------------------------------------------------------------------
  // Category 9: quality-assurance-testing
  // --------------------------------------------------------------------------
  'test-automation-sdet': {
    id: 'test-automation-sdet',
    titleAnchors: ['sdet', 'test automation engineer', 'qa automation engineer', 'automation test engineer'],
    domainSkills: ['sdet', 'selenium', 'cypress', 'playwright', 'test automation', 'testng', 'junit', 'webdriver'],
    contextKeywords: ['automated testing suite', 'test framework development', 'ci/cd test integration', 'regression suite', 'automated tests', 'qa automation', 'end-to-end testing', 'api automation'],
  },
  'manual-functional-testing': {
    id: 'manual-functional-testing',
    titleAnchors: ['qa engineer', 'qa analyst', 'manual tester', 'functional test engineer', 'software tester'],
    domainSkills: ['manual testing', 'functional testing', 'test cases', 'bug tracking', 'jira', 'regression testing'],
    contextKeywords: ['test plan execution', 'defect life cycle', 'user acceptance testing', 'test scenarios'],
    exclusionPatterns: [/\bsdet\b/i, /\btest automation\b/i],
  },
  'performance-testing': {
    id: 'performance-testing',
    titleAnchors: ['performance test engineer', 'load test engineer', 'performance tester'],
    domainSkills: ['performance testing', 'jmeter', 'gatling', 'loadrunner', 'locust', 'load testing', 'stress testing'],
    contextKeywords: ['latency analysis', 'throughput benchmarking', 'system bottlenecks', 'concurrency simulation'],
  },
  'mobile-qa-testing': {
    id: 'mobile-qa-testing',
    titleAnchors: ['mobile qa engineer', 'mobile test engineer', 'mobile app tester'],
    domainSkills: ['appium', 'espresso', 'xcuitest', 'mobile testing', 'device farm', 'ios testing', 'android testing'],
    contextKeywords: ['device fragmentation', 'mobile regression', 'real devices', 'app crashes'],
  },
  'security-qa-testing': {
    id: 'security-qa-testing',
    titleAnchors: ['security test engineer', 'security qa engineer'],
    domainSkills: ['security testing', 'dast', 'burp suite', 'web security testing', 'security validation'],
    contextKeywords: ['security regression', 'penetration verification', 'vulnerability validation'],
  },
  'api-testing': {
    id: 'api-testing',
    titleAnchors: ['api test engineer', 'api qa engineer', 'backend test engineer'],
    domainSkills: ['api testing', 'postman', 'rest assured', 'restassured', 'newman', 'karate', 'contract testing'],
    contextKeywords: ['endpoint validation', 'status codes', 'payload verification', 'rest api testing'],
  },

  // --------------------------------------------------------------------------
  // Category 10: mobile-development
  // --------------------------------------------------------------------------
  'android-development': {
    id: 'android-development',
    titleAnchors: ['android developer', 'android engineer', 'kotlin developer - android'],
    domainSkills: ['android', 'kotlin', 'android sdk', 'jetpack compose', 'coroutines', 'room', 'mvvm'],
    contextKeywords: ['play store', 'android architecture components', 'activity lifecycle', 'gradle android'],
  },
  'ios-development': {
    id: 'ios-development',
    titleAnchors: ['ios developer', 'ios engineer', 'swift developer'],
    domainSkills: ['ios', 'swift', 'swiftui', 'ios sdk', 'uikit', 'combine', 'xcode', 'coredata'],
    contextKeywords: ['app store deployment', 'apple design guidelines', 'cocoapods', 'view controllers'],
  },
  'react-native-development': {
    id: 'react-native-development',
    titleAnchors: ['react native developer', 'react native engineer'],
    domainSkills: ['react native', 'cross-platform mobile', 'expo', 'react navigation', 'javascript', 'typescript'],
    contextKeywords: ['bridge', 'mobile bundle', 'cross-platform apps', 'native modules'],
  },
  'flutter-development': {
    id: 'flutter-development',
    titleAnchors: ['flutter developer', 'flutter engineer', 'dart developer'],
    domainSkills: ['flutter', 'dart', 'flutter sdk', 'provider', 'riverpod', 'bloc'],
    contextKeywords: ['widgets', 'cross-platform ui', 'flutter state management'],
  },
  'mobile-architecture': {
    id: 'mobile-architecture',
    titleAnchors: ['mobile architect', 'lead mobile engineer', 'mobile core engineer'],
    domainSkills: ['mobile architecture', 'mobile core', 'app modularization', 'mobile ci/cd', 'app performance'],
    contextKeywords: ['mobile application architecture', 'cross-platform strategy', 'mobile sdk design'],
  },

  // --------------------------------------------------------------------------
  // Category 11: ui-ux-design
  // --------------------------------------------------------------------------
  'product-design': {
    id: 'product-design',
    titleAnchors: ['product designer', 'lead product designer', 'digital product designer'],
    domainSkills: ['product design', 'figma', 'wireframing', 'user journeys', 'prototyping', 'user-centric design'],
    contextKeywords: ['problem discovery', 'user testing', 'product interface', 'design thinking'],
  },
  'ui-visual-design': {
    id: 'ui-visual-design',
    titleAnchors: ['ui designer', 'visual designer', 'user interface designer'],
    domainSkills: ['ui design', 'visual design', 'typography', 'color systems', 'ui components', 'layouts'],
    contextKeywords: ['high-fidelity mockups', 'visual aesthetics', 'screen layouts', 'iconography'],
  },
  'ux-research': {
    id: 'ux-research',
    titleAnchors: ['ux researcher', 'user researcher', 'usability analyst'],
    domainSkills: ['ux research', 'usability testing', 'user interviews', 'surveys', 'heuristic evaluation', 'personas'],
    contextKeywords: ['qualitative research', 'quantitative user research', 'user insights', 'journey maps'],
  },
  'design-systems': {
    id: 'design-systems',
    titleAnchors: ['design systems designer', 'design systems engineer', 'design system lead'],
    domainSkills: ['design systems', 'figma tokens', 'component library', 'storybook', 'design tokens', 'accessibility'],
    contextKeywords: ['reusable components', 'atomic design', 'design system governance'],
  },
  'interaction-design': {
    id: 'interaction-design',
    titleAnchors: ['interaction designer', 'motion designer', 'ixd designer'],
    domainSkills: ['interaction design', 'motion design', 'micro-interactions', 'after effects', 'lottie', 'prototyping'],
    contextKeywords: ['transition animations', 'interactive prototypes', 'gestural interfaces'],
  },

  // --------------------------------------------------------------------------
  // Category 12: tech-support-it-ops
  // --------------------------------------------------------------------------
  'it-service-desk-support': {
    id: 'it-service-desk-support',
    titleAnchors: ['it support', 'service desk technician', 'helpdesk technician', 'desktop support engineer'],
    domainSkills: ['service desk', 'desktop support', 'helpdesk', 'it support', 'hardware troubleshooting', 'ticketing'],
    contextKeywords: ['incident resolution', 'password resets', 'printer configuration', 'end-user assistance'],
  },
  'application-support-engineering': {
    id: 'application-support-engineering',
    titleAnchors: ['application support engineer', 'app support engineer', 'production support analyst'],
    domainSkills: ['application support', 'production support', 'tier 2 support', 'log analysis', 'incident triage', 'sql'],
    contextKeywords: ['production bug escalation', 'application monitoring', 'business operational support'],
  },
  'it-service-management-ops': {
    id: 'it-service-management-ops',
    titleAnchors: ['itsm lead', 'servicenow administrator', 'change manager', 'incident manager', 'it service management'],
    domainSkills: ['servicenow', 'itsm', 'itil', 'change management', 'incident management', 'sla'],
    contextKeywords: ['service catalog', 'itil framework', 'service delivery', 'sla adherence', 'problem management', 'configuration management', 'cmdb', 'it operations', 'sla management'],
  },
  'enterprise-workplace-admin': {
    id: 'enterprise-workplace-admin',
    titleAnchors: ['m365 administrator', 'office 365 administrator', 'intune administrator', 'workplace administrator', 'microsoft administrator', 'microsoft 365 administrator'],
    domainSkills: ['m365', 'office 365', 'microsoft intune', 'entra id', 'exchange online', 'sharepoint admin'],
    contextKeywords: ['tenant administration', 'device management', 'mailbox management', 'workplace collaboration', 'microsoft 365', 'azure active directory', 'endpoint management', 'conditional access', 'device compliance'],
  },
  'technical-solutions-support': {
    id: 'technical-solutions-support',
    titleAnchors: ['technical account manager', 'solutions support engineer', 'partner technical support'],
    domainSkills: ['technical support', 'customer integration', 'api troubleshooting', 'client technical support'],
    contextKeywords: ['customer escalation', 'partner integrations', 'technical advisory'],
  },

  // --------------------------------------------------------------------------
  // Category 13: enterprise-technology
  // --------------------------------------------------------------------------
  'erp-sap-salesforce': {
    id: 'erp-sap-salesforce',
    titleAnchors: ['sap developer', 'sap consultant', 'sap engineer', 'abap developer', 'erp developer', 'workday engineer', 'salesforce engineer'],
    domainSkills: ['sap', 'abap', 's/4hana', 'erp', 'workday', 'hana', 'fiori', 'oracle apps', 'dynamics 365'],
    contextKeywords: ['erp implementation', 'sap modules', 'enterprise workflows', 'business processes', 'system integration'],
  },
  'enterprise-crm-platforms': {
    id: 'enterprise-crm-platforms',
    titleAnchors: ['salesforce developer', 'salesforce architect', 'crm developer', 'servicenow developer'],
    domainSkills: ['salesforce', 'apex', 'visualforce', 'lightning', 'soql', 'lwc', 'servicenow'],
    contextKeywords: ['crm workflows', 'apex triggers', 'enterprise integration', 'lightning web components'],
  },

  // --------------------------------------------------------------------------
  // Category 14: emerging-technologies
  // --------------------------------------------------------------------------
  'blockchain-web3': {
    id: 'blockchain-web3',
    titleAnchors: ['blockchain engineer', 'blockchain developer', 'web3 developer', 'smart contract engineer', 'solidity developer'],
    domainSkills: ['blockchain', 'solidity', 'web3', 'ethereum', 'smart contracts', 'defi', 'evm', 'hardhat'],
    contextKeywords: ['decentralized', 'smart contract', 'consensus', 'cryptography', 'on-chain', 'distributed ledger'],
  },
  'iot-robotics-engineering': {
    id: 'iot-robotics-engineering',
    titleAnchors: ['iot engineer', 'robotics engineer', 'embedded iot', 'autonomous systems engineer'],
    domainSkills: ['iot', 'mqtt', 'ros', 'ros2', 'robotics', 'edge computing', 'embedded linux', 'sensors'],
    contextKeywords: ['iot devices', 'edge devices', 'sensor fusion', 'robotics software', 'hardware integration', 'telemetry'],
  },

  // --------------------------------------------------------------------------
  // Category 15: product-architecture-consulting
  // --------------------------------------------------------------------------
  'technical-product-management': {
    id: 'technical-product-management',
    titleAnchors: ['technical product manager', 'technical pm', 'product manager - platform', 'product manager - api', 'product manager - cloud', 'product manager - data'],
    domainSkills: ['technical product management', 'api', 'microservices', 'cloud', 'architecture', 'sdk', 'platform', 'sql', 'agile'],
    contextKeywords: ['technical specifications', 'api strategy', 'developer experience', 'system architecture', 'engineering teams', 'platform roadmap', 'product architecture'],
    exclusionPatterns: [/\bsales\b/i, /\bmarketing\b/i],
  },
  'solutions-architecture': {
    id: 'solutions-architecture',
    titleAnchors: ['solutions architect', 'solution architect', 'enterprise architect', 'technical consultant', 'pre-sales engineer', 'sales engineer'],
    domainSkills: ['solutions architecture', 'system design', 'cloud architecture', 'microservices', 'apis', 'aws', 'azure', 'gcp', 'enterprise architecture'],
    contextKeywords: ['technical architecture', 'client solutions', 'proof of concept', 'system integration', 'scalability', 'technical advisory'],
  },
};

function matchesSkillText(text: string, skill: string): boolean {
  if (!text || !skill) return false;
  const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(^|[^a-zA-Z0-9_])${escaped}([^a-zA-Z0-9_]|$)`, 'i');
  return regex.test(text);
}

/**
 * Strips collaboration/liaison clauses before checking whether a skill is
 * genuinely required in the description rather than mentioned incidentally.
 */
function stripCollaborationClauses(text: string): string {
  if (!text) return '';
  return text.replace(/\b(?:collaborat\w*|liais\w*|work(?:ing)?\s+closely)\s+with\b[^.;\n]*/gi, ' ');
}

/**
 * Maps canonical 10 career directions to their aligned specialization IDs
 * for corroborating exact titleAnchor + non-title CareerDirection evidence.
 */
const CAREER_DIRECTION_SPECIALIZATIONS: Record<string, string[]> = {
  'cloud-engineer': [
    'cloud-infrastructure',
    'cloud-architecture',
    'aws-cloud-engineering',
    'azure-cloud-engineering',
    'gcp-cloud-engineering',
    'cloud-governance',
  ],
  'devops-engineer': [
    'devops-engineering',
    'platform-engineering',
    'build-release-engineering',
    'devsecops-engineering',
  ],
  'site-reliability-engineer': [
    'site-reliability-engineering',
    'observability-engineering',
  ],
  'virtualization-engineer': [
    'virtualization-engineering',
  ],
  'server-engineer': [
    'linux-systems-administration',
    'windows-administration',
    'datacenter-operations',
  ],
  'network-security-engineer': [
    'network-engineering',
    'network-security',
    'soc-incident-response',
    'identity-access-management',
  ],
  'backup-storage-engineer': [
    'enterprise-storage-engineering',
    'backup-disaster-recovery',
  ],
  'it-infrastructure-engineer': [
    'cloud-infrastructure',
    'linux-systems-administration',
    'windows-administration',
    'datacenter-operations',
  ],
  'microsoft-administrator': [
    'enterprise-workplace-admin',
    'windows-administration',
    'azure-cloud-engineering',
  ],
  'it-service-management': [
    'it-service-management-ops',
    'it-service-desk-support',
    'application-support-engineering',
  ],
};

// ============================================================================
// Core Evaluation Function for Single Specialization
// ============================================================================

function evaluateSpecialization(
  specRules: SpecializationRules,
  input: TaxonomyClassifierInput
): SpecializationEvidence {
  const spec = getSpecializationById(specRules.id)!;
  const lowerTitle = (input.title || '').toLowerCase().trim();
  const lowerDesc = (input.description || '').toLowerCase();
  const inputSkills = (input.skills || []).map((s) => s.toLowerCase().trim());
  const combinedContext = [
    lowerDesc,
    (input.responsibilities || []).join(' ').toLowerCase(),
    (input.requirements || []).join(' ').toLowerCase(),
  ].join(' ');
  const nonCollaborationContext = stripCollaborationClauses(combinedContext);

  // --------------------------------------------------------------------------
  // Signal 2: Domain Skills Match (Evaluated first to corroborate generic titles)
  // --------------------------------------------------------------------------
  const matchedSkills: string[] = [];

  for (const skill of specRules.domainSkills) {
    const hasInSkills = inputSkills.some((s) => s === skill || matchesSkillText(s, skill));
    const hasInTitle = matchesSkillText(lowerTitle, skill);
    const hasInDescription = matchesSkillText(nonCollaborationContext, skill);

    if (hasInSkills || hasInTitle || hasInDescription) {
      if (!matchedSkills.includes(skill)) {
        matchedSkills.push(skill);
      }
    }
  }

  let skillsRatio = 0.0;
  if (matchedSkills.length >= 4) {
    skillsRatio = 1.0;
  } else if (matchedSkills.length === 3) {
    skillsRatio = 0.75;
  } else if (matchedSkills.length === 2) {
    skillsRatio = 0.50;
  } else if (matchedSkills.length === 1) {
    skillsRatio = 0.25;
  }

  const skillsScore = skillsRatio * 0.30;

  // --------------------------------------------------------------------------
  // Signal 3: Context & Responsibilities Match
  // --------------------------------------------------------------------------
  const matchedContextKeywords: string[] = [];

  for (const kw of specRules.contextKeywords) {
    if (combinedContext.includes(kw)) {
      matchedContextKeywords.push(kw);
    }
  }

  let contextRatio = 0.0;
  if (matchedContextKeywords.length >= 3) {
    contextRatio = 1.0;
  } else if (matchedContextKeywords.length === 2) {
    contextRatio = 0.67;
  } else if (matchedContextKeywords.length === 1) {
    contextRatio = 0.33;
  }

  const contextScore = contextRatio * 0.20;

  // --------------------------------------------------------------------------
  // Signal 1: Title Match (Max 0.50)
  // --------------------------------------------------------------------------
  let titleScoreRatio = 0.0;
  const matchedTitleKeywords: string[] = [];

  for (const anchor of specRules.titleAnchors) {
    if (lowerTitle.includes(anchor)) {
      titleScoreRatio = 1.0; // Strong primary title anchor
      matchedTitleKeywords.push(anchor);
      break;
    }
  }

  // Partial match on specialization words if exact phrase not matched
  if (titleScoreRatio === 0.0) {
    const specWords = specRules.id.split('-').filter((w) => w.length > 2 && w !== 'development' && w !== 'engineering');
    const matchedWords = specWords.filter((w) => lowerTitle.includes(w));
    if (matchedWords.length > 0) {
      titleScoreRatio = (matchedWords.length / specWords.length) * 0.70;
      matchedTitleKeywords.push(...matchedWords);
    }
  }

  // Generic engineering title match with cross-category domain skill corroboration
  if (titleScoreRatio === 0.0) {
    const GENERIC_ENGINEERING_TITLE_PATTERN =
      /\b(software\s*(engineer|developer)|sde(\s*(i{1,3}|[123]|senior|lead|staff|principal))?\b|programmer|tech\s*lead|technical\s*lead|member\s*of\s*technical\s*staff|mts\b|application\s*developer|systems?\s*engineer|platform\s*engineer|infrastructure\s*engineer|lead\s*engineer|staff\s*engineer|principal\s*engineer)\b/i;

    if (GENERIC_ENGINEERING_TITLE_PATTERN.test(lowerTitle)) {
      const isEngineeringCategory = [
        'software-development',
        'cloud-computing',
        'devops-sre',
        'data-analytics',
        'ai-machine-learning',
        'cybersecurity',
        'database-storage',
        'quality-assurance-testing',
        'mobile-development',
        'networking-infrastructure',
      ].includes(spec.category);

      if (isEngineeringCategory) {
        // Strong domain evidence: 3+ matched domain skills, or 2 skills + 2 context keywords
        if (matchedSkills.length >= 3 || (matchedSkills.length >= 2 && matchedContextKeywords.length >= 2)) {
          titleScoreRatio = 0.60;
          matchedTitleKeywords.push('corroborated-generic-engineering-title');
        } else if (matchedSkills.length >= 2 || (matchedSkills.length >= 1 && matchedContextKeywords.length >= 1)) {
          // Moderate domain evidence: 2 skills, or 1 skill + 1 context keyword
          titleScoreRatio = 0.40;
          matchedTitleKeywords.push('moderate-generic-engineering-title');
        } else if (spec.category === 'software-development') {
          // Baseline generic software title with minimal/no domain keywords
          titleScoreRatio = 0.30;
          matchedTitleKeywords.push('generic-software-title');
        }
      }
    }
  }

  const titleScore = titleScoreRatio * 0.50;

  // --------------------------------------------------------------------------
  // Signal 4: Negative Exclusion Penalties (Anti-stacking, Max 0.30 ceiling)
  // --------------------------------------------------------------------------
  let penaltyGroup1 = 0.0; // Title exclusion
  let penaltyGroup2 = 0.0; // Conflicting signals
  let penaltyGroup3 = 0.0; // Incidental collaboration mention
  const penaltyReasons: string[] = [];

  if (specRules.exclusionPatterns) {
    for (const pat of specRules.exclusionPatterns) {
      if (pat.test(lowerTitle)) {
        penaltyGroup1 = 0.20;
        penaltyReasons.push(`Title explicitly conflicts with pattern: ${pat}`);
        break; // Non-stacking within group 1
      }
    }
  }

  // Signal conflict: strong title for another track with 0 skills for this track
  if (titleScoreRatio === 0.0 && matchedSkills.length === 0 && matchedContextKeywords.length > 0) {
    penaltyGroup2 = 0.15;
    penaltyReasons.push('Context mentions without title or skill anchors');
  }

  // Incidental mentions (e.g. "collaborate with X team")
  if (/\bcollaborat(e|es|ing) with\b|\bliaison with\b/i.test(combinedContext)) {
    for (const skill of specRules.domainSkills) {
      const escapedSkill = skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const collRegex = new RegExp(`collaborat\\w* with [^.]*\\b${escapedSkill}\\b`, 'i');
      if (collRegex.test(combinedContext) && !matchedSkills.includes(skill)) {
        penaltyGroup3 = 0.10;
        penaltyReasons.push(`Incidental mention of "${skill}" in collaboration context`);
        break;
      }
    }
  }

  const totalPenalties = Math.min(0.30, penaltyGroup1 + penaltyGroup2 + penaltyGroup3);
  const baseScore = titleScore + skillsScore + contextScore;
  const rawScore = Math.max(0.0, Math.min(1.0, baseScore - totalPenalties));

  return {
    specializationId: specRules.id,
    category: spec.category,
    rawScore,
    titleScore,
    skillsScore,
    contextScore,
    penaltiesApplied: totalPenalties,
    penaltyReasons,
    matchedTitleKeywords,
    matchedSkills,
    matchedContextKeywords,
  };
}

// ============================================================================
// Secondary Specialization Qualification Filter
// ============================================================================

function isSecondaryQualified(
  candidate: SpecializationEvidence,
  primarySpecializationId: string,
  input: TaxonomyClassifierInput
): boolean {
  // 1. Non-identity with primary
  if (candidate.specializationId === primarySpecializationId) {
    return false;
  }

  // 2. Score floor: rawScore >= 0.40
  if (candidate.rawScore < 0.40) {
    return false;
  }

  // 3. Substantive evidence: Must have >= 2 domain skills OR explicit secondary title modifier
  const lowerTitle = (input.title || '').toLowerCase();
  const rules = SPECIALIZATION_RULES[candidate.specializationId];
  const hasTitleAnchor = rules ? rules.titleAnchors.some((a) => lowerTitle.includes(a)) : false;
  const hasSubstantiveSkills = candidate.matchedSkills.length >= 2;

  if (!hasSubstantiveSkills && !hasTitleAnchor) {
    return false; // Rejects single incidental keyword
  }

  // 4. Must not have an active Group 1 exclusion penalty
  if (candidate.penaltyReasons.some((r) => r.includes('Title explicitly conflicts'))) {
    return false;
  }

  return true;
}

// ============================================================================
// Main Taxonomy Classifier Class
// ============================================================================

export class TaxonomyClassifier {
  /**
   * Deterministically classifies a job posting into the approved 12-category,
   * 74-specialization taxonomy.
   */
  static classify(input: TaxonomyClassifierInput): TaxonomyClassificationResult {
    // 1. Validate empty/malformed inputs
    if (!input || !input.title || typeof input.title !== 'string' || input.title.trim().length === 0) {
      return {
        primaryCategory: null,
        primarySpecialization: null,
        secondarySpecializations: [],
        confidence: 0.0,
        status: 'LOW_CONFIDENCE',
        explanation: 'Input lacks a valid job title.',
        legacyEquivalent: null,
        evidence: {
          primary: null,
          secondaries: [],
          nearTieCandidate: null,
          topSpecializationScores: [],
          allCategoryScores: {},
        },
      };
    }

    // 2. Evaluate all 74 approved specializations
    const allEvaluated: SpecializationEvidence[] = [];
    const allCategoryScores: Record<string, number> = {};

    for (const catId of APPROVED_CATEGORY_IDS) {
      allCategoryScores[catId] = 0.0;
    }

    for (const specId of APPROVED_SPECIALIZATION_IDS) {
      const rules = SPECIALIZATION_RULES[specId];
      if (rules) {
        const ev = evaluateSpecialization(rules, input);
        allEvaluated.push(ev);
        if (ev.rawScore > (allCategoryScores[ev.category] || 0)) {
          allCategoryScores[ev.category] = Math.round(ev.rawScore * 100) / 100;
        }
      }
    }

    // 3. Deterministic Sorting: rawScore DESC, specializationId ASC
    allEvaluated.sort((a, b) => {
      if (b.rawScore !== a.rawScore) {
        return b.rawScore - a.rawScore;
      }
      return a.specializationId.localeCompare(b.specializationId);
    });

    // 3b. Corroboration when no specialization reached 0.70 on its own:
    //   (a) Legacy 10-direction CareerDirectionClassifier corroboration, OR
    //   (b) Broad technology corroboration: exact titleAnchor + >= 2 non-title signals
    //       (requiring at least one skill in skills[]/description or context keyword,
    //        never double-counting title-only evidence).
    if (allEvaluated[0] && allEvaluated[0].rawScore >= 0.50 && allEvaluated[0].rawScore < 0.70) {
      const cdMatch = CareerDirectionClassifier.classify(
        input.title,
        input.description || '',
        input.skills || []
      );
      const lowerTitle = input.title.toLowerCase().trim();
      const inputSkillsLower = (input.skills || []).map((s) => s.toLowerCase().trim());
      const nonCollabContext = stripCollaborationClauses(
        [
          (input.description || '').toLowerCase(),
          (input.responsibilities || []).join(' ').toLowerCase(),
          (input.requirements || []).join(' ').toLowerCase(),
        ].join(' ')
      );

      const alignedSpecs =
        cdMatch && cdMatch.confidence >= 0.70
          ? CAREER_DIRECTION_SPECIALIZATIONS[cdMatch.careerDirection] || []
          : [];
      const hasCdNonTitle =
        cdMatch && cdMatch.confidence >= 0.70
          ? cdMatch.matchedKeywords.some((k) => !k.startsWith('title:'))
          : false;

      let boosted = false;
      for (const ev of allEvaluated) {
        const rules = SPECIALIZATION_RULES[ev.specializationId];
        const hasExactTitleAnchor = rules ? rules.titleAnchors.some((a) => lowerTitle.includes(a)) : false;
        const hasTitleConflict = ev.penaltyReasons.some((r) => r.includes('Title explicitly conflicts'));
        if (ev.rawScore < 0.50 || !hasExactTitleAnchor || hasTitleConflict) {
          continue;
        }

        const legacyCorroborated = hasCdNonTitle && alignedSpecs.includes(ev.specializationId);

        // Count independent non-title skills (present in structured skills or non-collab description)
        const nonTitleSkillMatches = ev.matchedSkills.filter(
          (sk) =>
            inputSkillsLower.some((s) => s === sk || matchesSkillText(s, sk)) ||
            matchesSkillText(nonCollabContext, sk)
        );
        const broadTechCorroborated =
          nonTitleSkillMatches.length >= 2 ||
          (nonTitleSkillMatches.length >= 1 && ev.matchedContextKeywords.length >= 1);

        if (legacyCorroborated || broadTechCorroborated) {
          ev.rawScore = Math.min(0.75, ev.rawScore + (legacyCorroborated ? 0.15 : 0.10));
          if (ev.rawScore > (allCategoryScores[ev.category] || 0)) {
            allCategoryScores[ev.category] = Math.round(ev.rawScore * 100) / 100;
          }
          boosted = true;
        }
      }

      if (boosted) {
        allEvaluated.sort((a, b) => {
          if (b.rawScore !== a.rawScore) {
            return b.rawScore - a.rawScore;
          }
          return a.specializationId.localeCompare(b.specializationId);
        });
      }
    }

    const top1 = allEvaluated[0];
    const top2 = allEvaluated.length > 1 ? allEvaluated[1] : null;

    const topSpecializationScores: SpecializationScoreSummary[] = allEvaluated.slice(0, 5).map((e) => ({
      specializationId: e.specializationId,
      category: e.category,
      score: Math.round(e.rawScore * 100) / 100,
    }));

    // 4. Invariant: If top score < 0.50, all primary & secondary fields MUST be null / empty
    if (!top1 || top1.rawScore < 0.50) {
      const roundedConf = top1 ? Math.round(top1.rawScore * 100) / 100 : 0.0;
      return {
        primaryCategory: null,
        primarySpecialization: null,
        secondarySpecializations: [],
        confidence: roundedConf,
        status: 'LOW_CONFIDENCE',
        explanation: `Insufficient technical evidence (score: ${top1 ? top1.rawScore.toFixed(3) : 0} < 0.50).`,
        legacyEquivalent: null,
        evidence: {
          primary: top1 || null,
          secondaries: [],
          nearTieCandidate: null,
          topSpecializationScores,
          allCategoryScores,
        },
      };
    }

    // Primary candidate is valid (rawScore >= 0.50)
    const primarySpecialization = top1.specializationId;
    const specDef = getSpecializationById(primarySpecialization)!;
    const primaryCategory = specDef.category;
    const legacyEquivalent = getLegacyEquivalent(primarySpecialization);

    // 5. Status Determination using unrounded floating-point rawScore
    let status: ClassificationOutcome;
    let explanation: string;
    let nearTieCandidate: NearTieCandidateInfo | null = null;

    if (top1.rawScore < 0.70) {
      status = 'NEEDS_HUMAN_REVIEW';
      explanation = `Moderate confidence (score: ${top1.rawScore.toFixed(3)} in [0.50, 0.70)). Human review required.`;
    } else {
      // Score >= 0.70: Apply Deterministic Heuristic Ambiguity Safeguard (delta < 0.10)
      const delta = top2 ? Math.round((top1.rawScore - top2.rawScore) * 1000) / 1000 : 1.0;

      if (top2 && delta < 0.10) {
        status = 'NEEDS_HUMAN_REVIEW';
        explanation = `NEAR_TIE_AMBIGUITY: Top candidate '${top1.specializationId}' (${top1.rawScore.toFixed(2)}) is within heuristic margin of '${top2.specializationId}' (${top2.rawScore.toFixed(2)}, delta: ${delta.toFixed(2)} < 0.10).`;

        // Record near-tie candidate metadata
        nearTieCandidate = {
          specializationId: top2.specializationId,
          category: top2.category,
          rawScore: top2.rawScore,
          delta,
          evidence: top2,
          qualifiedForSecondary: isSecondaryQualified(top2, primarySpecialization, input),
        };
      } else {
        status = 'AUTO_CLASSIFIED';
        explanation = `High confidence clear winner: '${top1.specializationId}' (score: ${top1.rawScore.toFixed(2)}, delta: ${delta.toFixed(2)} >= 0.10).`;
      }
    }

    // 6. Secondary Specializations Selection (Strict Filter)
    const secondarySpecializations: string[] = [];
    const secondariesEvidence: SpecializationEvidence[] = [];

    for (let i = 1; i < allEvaluated.length; i++) {
      const candidate = allEvaluated[i];
      if (isSecondaryQualified(candidate, primarySpecialization, input)) {
        secondarySpecializations.push(candidate.specializationId);
        secondariesEvidence.push(candidate);
        if (secondarySpecializations.length === 2) {
          break; // Maximum 2 secondary specializations
        }
      }
    }

    const confidence = Math.round(top1.rawScore * 100) / 100;

    return {
      primaryCategory,
      primarySpecialization,
      secondarySpecializations,
      confidence,
      status,
      explanation,
      legacyEquivalent,
      evidence: {
        primary: top1,
        secondaries: secondariesEvidence,
        nearTieCandidate,
        topSpecializationScores,
        allCategoryScores,
      },
    };
  }
}
