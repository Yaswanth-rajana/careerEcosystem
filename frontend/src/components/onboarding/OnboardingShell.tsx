'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/AuthContext';
import { OnboardingHeader } from './OnboardingHeader';
import { OnboardingProgress } from './OnboardingProgress';
import { ResumeUploadBanner } from './ResumeUploadBanner';
import {
  autofillResumeToPayload,
  AutofillSummary,
} from './resume-review/autofillResumeToPayload';

import { PersonalInfoStep } from './steps/PersonalInfoStep';
import { EducationStep } from './steps/EducationStep';
import { ExperienceStep } from './steps/ExperienceStep';
import { SkillsStep } from './steps/SkillsStep';
import { ProjectsStep } from './steps/ProjectsStep';
import { CareerDirectionStep } from './steps/CareerDirectionStep';
import { JobPreferencesStep } from './steps/JobPreferencesStep';
import { ReviewStep } from './steps/ReviewStep';

import {
  FullOnboardingPayload,
  Step1AboutYouInput,
  EducationItemInput,
  ExperienceItemInput,
  UserSkillInput,
  ProjectItemInput,
  Step6CareerDirectionInput,
  Step7PreferencesInput,
} from '@backend/validations/onboardingSchemas';
import { ParsedResumeData } from '@backend/services/resumeParserService';
import { ArrowRight, ArrowLeft, Loader2, AlertCircle } from 'lucide-react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { findCareerSlugByTitle, getCareerPathBySlug, setSavedTargetRole } from '@/lib/careers/career-repository';

export const OnboardingShell: React.FC = () => {
  const router = useRouter();
  const { user, refreshUser } = useAuth();
  const shouldReduceMotion = useReducedMotion();

  const [isLoading, setIsLoading] = useState(true);
  const [currentStep, setCurrentStep] = useState<number>(1);
  const [completedSteps, setCompletedSteps] = useState<number[]>([]);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [isResumed, setIsResumed] = useState<boolean>(false);
  const [isAlreadyOnboarded, setIsAlreadyOnboarded] = useState<boolean>(false);

  // Resume Autofill State
  const [autofillSummary, setAutofillSummary] = useState<AutofillSummary | null>(null);
  const autofillSummaryRef = useRef<AutofillSummary | null>(null);

  const updateAutofillSummary = useCallback((summary: AutofillSummary | null) => {
    autofillSummaryRef.current = summary;
    setAutofillSummary(summary);
  }, []);

  // Main Form Payload
  const [payload, setPayload] = useState<FullOnboardingPayload>({
    aboutYou: {
      name: '',
      phone: '',
      location: '',
      candidateType: 'STUDENT',
      headline: '',
      bio: '',
    },
    education: [],
    hasNoExperience: false,
    experience: [],
    skills: [],
    projects: [],
    careerDirection: {
      targetRole: '',
      careerField: '',
      targetIndustry: '',
      careerGoalType: 'Get my first job',
      timeframe: 'Immediate (1-3 months)',
      notes: '',
    },
    preferences: {
      preferredJobType: 'Full-time',
      preferredLocation: '',
      workEnvironment: 'Remote',
      willingToRelocate: false,
      preferredIndustries: [],
      preferredSalaryRange: '',
      learningStyle: ['Hands-on projects', 'Structured Courses'],
      availableHoursPerWeek: '5–10 hours/week',
      mentorshipNeeds: ['Career direction'],
    },
    certifications: [],
    achievements: [],
    professionalLinks: [],
  });

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const userNameRef = useRef(user?.name);
  userNameRef.current = user?.name;

  // Auto-save debounce ref & active initial-fetch abort controller
  const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const fetchControllerRef = useRef<AbortController | null>(null);

  // Lifecycle-safe onboarding state loader (supports React 18 Strict Mode & manual retries)
  const loadInitialState = useCallback(
    async (externalSignal?: AbortSignal) => {
      if (externalSignal?.aborted) return;

      let controller: AbortController | null = null;
      if (!externalSignal) {
        fetchControllerRef.current?.abort();
        controller = new AbortController();
        fetchControllerRef.current = controller;
      }
      const activeSignal = externalSignal || controller?.signal;

      try {
        setIsLoading(true);
        setLoadError(null);
        const res = await fetch('/api/onboarding', { signal: activeSignal });
        if (activeSignal?.aborted) return;

        if (!res.ok) {
          if (res.status === 401) {
            router.push('/login');
            return;
          }
          throw new Error('Failed to load your saved onboarding progress.');
        }
        const data = await res.json();
        if (activeSignal?.aborted) return;

        if (data) {
          const rawStep = data.progress?.currentStep || 1;
          const restoredStep = Math.min(Math.max(1, rawStep), 8);
          const restoredCompleted = Array.isArray(data.progress?.completedSteps)
            ? data.progress.completedSteps
            : [];

          if (data.isOnboarded) {
            setIsAlreadyOnboarded(true);
          }

          if (restoredStep > 1 || restoredCompleted.length > 0) {
            setIsResumed(true);
          }

          setCurrentStep(data.isOnboarded ? 8 : restoredStep);
          setCompletedSteps(restoredCompleted);

          // Populate payload from normalized profile and user
          if (data.profile || data.name) {
            setPayload({
              aboutYou: {
                name: data.name || userNameRef.current || '',
                phone: data.profile?.phone || '',
                location: data.profile?.location || '',
                candidateType: (data.profile?.candidateType as any) || 'STUDENT',
                headline: data.profile?.headline || '',
                bio: data.profile?.bio || '',
              },
              education: (data.profile?.education || []).map((e: any) => ({
                id: e.id,
                institution: e.institution,
                degree: e.degree,
                fieldOfStudy: e.fieldOfStudy,
                location: e.location || '',
                startYear: e.startYear,
                endYear: e.endYear,
                isCurrent: e.isCurrent,
                gpa: e.gpa || '',
                coursework: e.coursework || '',
                source: e.source || 'USER',
              })),
              hasNoExperience: data.profile?.experience?.length === 0,
              experience: (data.profile?.experience || []).map((exp: any) => ({
                id: exp.id,
                company: exp.company,
                roleTitle: exp.roleTitle,
                employmentType: exp.employmentType || 'Full-time',
                location: exp.location || '',
                startDate: exp.startDate,
                endDate: exp.endDate,
                isCurrent: exp.isCurrent,
                description: exp.description || '',
                source: exp.source || 'USER',
              })),
              skills: (data.profile?.userSkills || []).map((us: any) => ({
                id: us.id,
                name: us.skill?.name || 'Skill',
                category: us.skill?.category || 'General',
                level: (us.level as any) || 'INTERMEDIATE',
                source: (us.source as any) || 'USER',
                verified: Boolean(us.verified),
              })),
              projects: (data.profile?.projects || []).map((p: any) => ({
                id: p.id,
                title: p.title,
                description: p.description || '',
                role: p.role || '',
                technologies: p.technologies || [],
                projectType: p.projectType || 'Personal',
                projectUrl: p.projectUrl || '',
                githubUrl: p.githubUrl || '',
                source: p.source || 'USER',
              })),
              careerDirection: {
                targetRole: data.profile?.careerGoal?.targetRole || '',
                careerField: data.profile?.careerGoal?.careerField || '',
                targetIndustry: data.profile?.careerGoal?.targetIndustry || '',
                careerGoalType: data.profile?.careerGoal?.careerGoalType || 'Get my first job',
                timeframe: data.profile?.careerGoal?.timeframe || 'Immediate (1-3 months)',
                notes: data.profile?.careerGoal?.notes || '',
              },
              preferences: {
                preferredJobType: data.profile?.jobPreference?.preferredJobType || 'Full-time',
                preferredLocation: data.profile?.jobPreference?.preferredLocation || '',
                workEnvironment: data.profile?.jobPreference?.workEnvironment || 'Remote',
                willingToRelocate: Boolean(data.profile?.jobPreference?.willingToRelocate),
                preferredIndustries: data.profile?.jobPreference?.preferredIndustries || [],
                preferredSalaryRange: data.profile?.jobPreference?.preferredSalaryRange || '',
                learningStyle: data.profile?.learningStyle || ['Hands-on projects'],
                availableHoursPerWeek: data.profile?.availableHoursPerWeek || '5–10 hours/week',
                mentorshipNeeds: data.profile?.mentorshipNeeds || ['Career direction'],
              },
              certifications: data.profile?.certifications || [],
              achievements: data.profile?.achievements || [],
              professionalLinks: data.profile?.professionalLinks || [],
            });
          }

          const draftData = data.progress?.draftData;
          if (draftData && typeof draftData === 'object') {
            const isEnvelope = Boolean(
              draftData.payload && typeof draftData.payload === 'object'
            );
            const draftPayload = isEnvelope ? draftData.payload : draftData;
            const draftSavedAt = draftData._savedAt
              ? new Date(draftData._savedAt).getTime()
              : null;
            const progressSavedAt = data.progress?.lastSavedAt
              ? new Date(data.progress.lastSavedAt).getTime()
              : null;
            const draftIsStale = Boolean(
              draftSavedAt !== null &&
                progressSavedAt !== null &&
                progressSavedAt > draftSavedAt
            );

            if (draftPayload && !draftIsStale) {
              setPayload((previous) => ({ ...previous, ...draftPayload }));
            }

            if (
              draftData.autofillSummary &&
              typeof draftData.autofillSummary === 'object' &&
              !data.isOnboarded &&
              !draftIsStale
            ) {
              updateAutofillSummary(draftData.autofillSummary);
            }
          }
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || activeSignal?.aborted) {
          return;
        }
        console.error('Failed to load onboarding state:', err);
        setLoadError(
          err?.message || 'Unable to load your saved onboarding state. Changes may not sync until reconnected.'
        );
      } finally {
        if (!activeSignal?.aborted) {
          setIsLoading(false);
        }
      }
    },
    [router, updateAutofillSummary]
  );

  // Fetch initial onboarding state on mount with AbortController cleanup (React Strict Mode safe)
  useEffect(() => {
    const controller = new AbortController();
    fetchControllerRef.current = controller;
    loadInitialState(controller.signal);

    return () => {
      controller.abort();
    };
  }, [loadInitialState]);

  // Debounced progressive auto-save engine
  const triggerAutoSave = useCallback(
    (
      currentPayload: FullOnboardingPayload,
      step: number,
      summaryState: AutofillSummary | null = autofillSummaryRef.current
    ) => {
      setSaveStatus('saving');
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);

      saveTimeoutRef.current = setTimeout(async () => {
        try {
          const res = await fetch('/api/onboarding', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              currentStep: step,
              draftData: {
                version: 2,
                payload: currentPayload,
                autofillSummary: summaryState,
              },
            }),
          });
          if (!res.ok) throw new Error('Autosave failed');
          setSaveStatus('saved');
        } catch {
          setSaveStatus('error');
        }
      }, 750);
    },
    []
  );

  const updatePayload = (partial: Partial<FullOnboardingPayload>) => {
    setPayload((prev) => {
      const next = { ...prev, ...partial };
      triggerAutoSave(next, currentStep);
      return next;
    });
  };

  // Resume Autofill Handler
  const handleResumeExtracted = (parsedData: ParsedResumeData, filename: string) => {
    const { updatedPayload, summary } = autofillResumeToPayload(payload, parsedData, filename);
    setPayload(updatedPayload);
    updateAutofillSummary(summary);
    triggerAutoSave(updatedPayload, currentStep, summary);
  };

  // Step Validation & Save
  const validateStep = (step: number): boolean => {
    setErrors({});
    const newErrors: Record<string, string> = {};

    if (step === 1) {
      if (!payload.aboutYou.name || payload.aboutYou.name.trim().length < 2) {
        newErrors.name = 'Name is required (at least 2 characters)';
      }
      const rawDigits = (payload.aboutYou.phone || '').replace(/\D/g, '');
      const phoneDigits = (rawDigits.length > 10 && rawDigits.startsWith('91'))
        ? rawDigits.slice(2)
        : (rawDigits.length > 10 && rawDigits.startsWith('0'))
        ? rawDigits.slice(1)
        : rawDigits;
      if (!phoneDigits || phoneDigits.length !== 10) {
        newErrors.phone = 'Please enter a valid 10-digit Indian mobile number';
      } else if (!/^[6-9]\d{9}$/.test(phoneDigits)) {
        newErrors.phone = 'Indian mobile number should start with 6, 7, 8, or 9';
      }
      if (!payload.aboutYou.location || payload.aboutYou.location.trim().length < 2) {
        newErrors.location = 'Location is required';
      }
    }

    if (step === 2) {
      const isStudent = payload.aboutYou.candidateType === 'STUDENT' || payload.aboutYou.candidateType === 'GRADUATE';
      if (isStudent && payload.education.length === 0) {
        newErrors.general = 'Please add at least one education entry.';
      }
    }

    if (step === 3) {
      const isStudent =
        payload.aboutYou.candidateType === 'STUDENT' ||
        payload.aboutYou.candidateType === 'GRADUATE';
      if (!isStudent && !payload.hasNoExperience && payload.experience.length === 0) {
        newErrors.general = 'Please add at least one work experience entry or mark "No prior work experience".';
      }
    }

    if (step === 4) {
      if (!payload.skills || payload.skills.length === 0) {
        newErrors.skills = 'Please add at least one skill.';
      }
    }

    if (step === 6) {
      if (!payload.careerDirection.targetRole) {
        newErrors.targetRole = 'Target job role is required.';
      }
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return false;
    }
    return true;
  };

  // Step transition scroll reference
  const rightPaneRef = useRef<HTMLDivElement | null>(null);

  const scrollToRightPaneTop = () => {
    if (rightPaneRef.current) {
      rightPaneRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleNextStep = async () => {
    if (!validateStep(currentStep)) return;

    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }

    setSaveStatus('saving');
    setErrors({});

    try {
      const res = await fetch('/api/onboarding/step', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stepNumber: currentStep,
          payload: {
            aboutYou: payload.aboutYou,
            education: payload.education,
            experience: payload.experience,
            hasNoExperience: payload.hasNoExperience,
            skills: payload.skills,
            projects: payload.projects,
            careerDirection: payload.careerDirection,
            preferences: payload.preferences,
            certifications: payload.certifications,
            achievements: payload.achievements,
            professionalLinks: payload.professionalLinks,
          },
        }),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save step progress.');
      }

      setSaveStatus('saved');

      // Update completedSteps from authoritative server response
      if (data.progress?.completedSteps) {
        setCompletedSteps(data.progress.completedSteps);
      } else {
        setCompletedSteps((prev) => Array.from(new Set([...prev, currentStep])));
      }

      // Advance step
      const targetNextStep = Math.min(Math.max(1, data.nextStep ?? (currentStep < 8 ? currentStep + 1 : currentStep)), 8);
      setCurrentStep(targetNextStep);
      scrollToRightPaneTop();
    } catch (err: any) {
      setSaveStatus('error');
      setErrors({
        general: err.message || 'A network error occurred while saving your progress. Please try again.',
      });
      // CRITICAL: Do NOT mark step completed, do NOT advance currentStep on failure!
    }
  };

  const handlePrevStep = () => {
    if (currentStep > 1) {
      setCurrentStep((prev) => prev - 1);
      scrollToRightPaneTop();
    }
  };

  // Atomic Completion Call
  const handleFinalCompletion = async () => {
    const s1 = validateStep(1);
    const s2 = validateStep(2);
    const s4 = validateStep(4);
    const s6 = validateStep(6);
    if (!s1 || !s2 || !s4 || !s6) {
      const missingStep = !s1 ? 1 : !s2 ? 2 : !s4 ? 4 : 6;
      setErrors((prev) => ({
        ...prev,
        general: `Please complete all required fields in Step ${missingStep} before finishing.`,
      }));
      return;
    }

    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }

    setIsSubmitting(true);
    setErrors({});

    try {
      const res = await fetch('/api/onboarding/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const result = await res.json();

      if (!res.ok) {
        throw new Error(result.error || 'Completion failed');
      }

      // Sync user chosen target role to local saved roles so "My Path" navigates there
      if (payload.careerDirection?.targetRole) {
        const matchedSlug = findCareerSlugByTitle(payload.careerDirection.targetRole);
        if (matchedSlug) {
          const career = getCareerPathBySlug(matchedSlug);
          if (career) {
            setSavedTargetRole({
              slug: career.slug,
              title: career.title,
              category: career.category,
            });
          }
        }
      }

      await refreshUser();
      router.push(result.redirectUrl || '/dashboard');
    } catch (err: any) {
      setErrors({ general: err.message || 'Failed to complete profile.' });
      setIsSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F7F8FC] text-slate-900">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="w-8 h-8 text-[#6366F1] animate-spin" />
          <span className="text-xs text-slate-500 font-medium">Loading your CONTUNITY.COM profile…</span>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen lg:h-screen lg:max-h-screen flex flex-col justify-between bg-[#F7F8FC] text-slate-900 font-sans antialiased selection:bg-[#6366F1]/20 selection:text-[#6366F1] lg:overflow-hidden">
      {/* Onboarding Focused Header */}
      <OnboardingHeader saveStatus={saveStatus} />

      {/* Main Container: Plain 30% / 70% Split Layout */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-6 lg:overflow-hidden flex flex-col min-h-0">
        {isAlreadyOnboarded && (
          <div className="mb-4 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-3 shrink-0">
            <span className="text-xs font-medium text-emerald-800">
              Your CONTUNITY.COM profile is already active. You can update details below or return to your dashboard.
            </span>
            <button
              type="button"
              onClick={() => router.push('/dashboard')}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shrink-0 transition-colors"
            >
              Go to Dashboard
            </button>
          </div>
        )}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-16 items-start lg:h-full lg:min-h-0 flex-1">
          {/* Left Column (30%): Plain Vertical Stepper */}
          <div className="lg:col-span-4 lg:max-w-sm lg:h-full lg:overflow-y-auto pl-2 pr-2 py-1 shrink-0">
            <OnboardingProgress
              currentStep={currentStep}
              totalSteps={8}
              completedSteps={completedSteps}
              onSelectStep={(step) => {
                if (completedSteps.includes(step) || step <= currentStep) {
                  setCurrentStep(step);
                  scrollToRightPaneTop();
                }
              }}
            />
          </div>

          {/* Right Column (70%): Form Area & Compact Resume Banner */}
          <div
            ref={rightPaneRef}
            className="lg:col-span-8 space-y-8 lg:h-full lg:overflow-y-auto lg:pr-3 min-h-0 pb-6 scroll-smooth"
          >
            {/* Step 1 Short Compact Resume Upload Banner */}
            {currentStep === 1 && (
              <ResumeUploadBanner
                onResumeExtracted={handleResumeExtracted}
                onContinueManually={() => {}}
                autofillSummary={autofillSummary}
                onClearAutofillSummary={() => updateAutofillSummary(null)}
              />
            )}

            {/* Main Active Form Container */}
            <div className="w-full relative">
              {loadError && (
                <div className="mb-4 p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>{loadError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => loadInitialState()}
                    className="px-3 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 font-semibold shrink-0 transition-colors"
                  >
                    Retry
                  </button>
                </div>
              )}
              {errors.general && currentStep < 8 && (
                <div className="mb-4 p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>{errors.general}</span>
                </div>
              )}
              <AnimatePresence mode="wait">
                <motion.div
                  key={currentStep}
                  initial={shouldReduceMotion ? { opacity: 1 } : { opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={shouldReduceMotion ? { opacity: 1 } : { opacity: 0, x: -10 }}
                  transition={{ duration: 0.3 }}
                >
                  {currentStep === 1 && (
                    <PersonalInfoStep
                      formData={payload.aboutYou}
                      accountEmail={user?.email || 'candidate@example.com'}
                      onChange={(updated) =>
                        updatePayload({ aboutYou: { ...payload.aboutYou, ...updated } })
                      }
                      errors={errors}
                    />
                  )}

                  {currentStep === 2 && (
                    <EducationStep
                      educationList={payload.education}
                      onChange={(updated) => updatePayload({ education: updated })}
                      errors={errors}
                      isStudent={
                        payload.aboutYou.candidateType === 'STUDENT' ||
                        payload.aboutYou.candidateType === 'GRADUATE'
                      }
                    />
                  )}

                  {currentStep === 3 && (
                    <ExperienceStep
                      experienceList={payload.experience}
                      hasNoExperience={payload.hasNoExperience}
                      onChangeExperience={(updated) => updatePayload({ experience: updated })}
                      onChangeNoExperience={(noExp) => updatePayload({ hasNoExperience: noExp })}
                      errors={errors}
                    />
                  )}

                  {currentStep === 4 && (
                    <SkillsStep
                      skillsList={payload.skills}
                      onChange={(updated) => updatePayload({ skills: updated })}
                      errors={errors}
                    />
                  )}

                  {currentStep === 5 && (
                    <ProjectsStep
                      projectsList={payload.projects}
                      onChange={(updated) => updatePayload({ projects: updated })}
                      errors={errors}
                    />
                  )}

                  {currentStep === 6 && (
                    <CareerDirectionStep
                      formData={payload.careerDirection}
                      onChange={(updated) =>
                        updatePayload({ careerDirection: { ...payload.careerDirection, ...updated } })
                      }
                      errors={errors}
                    />
                  )}

                  {currentStep === 7 && (
                    <JobPreferencesStep
                      formData={payload.preferences}
                      onChange={(updated) =>
                        updatePayload({ preferences: { ...payload.preferences, ...updated } })
                      }
                      errors={errors}
                      isStudent={
                        payload.aboutYou.candidateType === 'STUDENT' ||
                        payload.aboutYou.candidateType === 'GRADUATE'
                      }
                    />
                  )}

                  {currentStep === 8 && (
                    <ReviewStep
                      payload={payload}
                      accountEmail={user?.email || 'candidate@example.com'}
                      onEditStep={(step) => {
                        setCurrentStep(step);
                        scrollToRightPaneTop();
                      }}
                      onComplete={handleFinalCompletion}
                      isSubmitting={isSubmitting}
                      error={errors.general}
                    />
                  )}
                </motion.div>
              </AnimatePresence>

              {/* Navigation Controls (Steps 1 to 7) */}
              {currentStep < 8 && (
                <div className="flex items-center justify-between border-t border-slate-200/80 pt-6 mt-8">
                  <button
                    type="button"
                    onClick={handlePrevStep}
                    disabled={currentStep === 1}
                    className="h-11 px-5 rounded-xl border border-slate-200 text-slate-600 font-semibold text-xs flex items-center gap-2 hover:text-slate-900 hover:border-slate-300 transition-colors disabled:opacity-30 disabled:pointer-events-none"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>Back</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleNextStep}
                    disabled={saveStatus === 'saving' || isSubmitting}
                    className="h-12 px-7 rounded-xl bg-blue-600 hover:bg-black text-white font-bold text-sm flex items-center gap-2 shadow-lg shadow-blue-500/20 hover:-translate-y-0.5 active:translate-y-0 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:translate-y-0"
                  >
                    <span>{saveStatus === 'saving' ? 'Saving...' : 'Continue'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </main>


      {/* Footer Notice */}
      <footer className="w-full py-3 text-center text-xs text-slate-500 border-t border-slate-200/80 shrink-0">
        © {new Date().getFullYear()} CONTUNITY.COM. Mandatory Candidate Profile Foundation. All progress auto-saved server-side.
      </footer>
    </div>
  );
};
