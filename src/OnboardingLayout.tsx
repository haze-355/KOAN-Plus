import { memo } from "react";
import { AppBrand } from "./AppBrand";
import { LanguageSelect } from "./DisplayLanguageSetting";
import ThemeToggle, { type Theme } from "./ThemeToggle";

export const OnboardingHeader = memo(function OnboardingHeader({ theme, toggle }: {
  theme: Theme;
  toggle: () => void;
}) {
  return <header className="onboarding-header">
    <AppBrand />
    <LanguageSelect />
    <ThemeToggle onToggle={toggle} theme={theme} />
  </header>;
});
