import { AuthPage } from '@/components/auth/AuthPage';

export const metadata = {
  title: 'Create Account | CONTUNITY.COM',
  description: 'Build your profile and discover your next step on CONTUNITY.COM.',
};

export default function RegisterPage() {
  return <AuthPage initialMode="signup" />;
}
