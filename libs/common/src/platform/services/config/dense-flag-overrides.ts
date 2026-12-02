// bitwarden-dense fork: feature flags pinned locally, regardless of what the server says.
import { AllowedFeatureFlagTypes, FeatureFlag } from "../../../enums/feature-flag.enum";

export const DENSE_FLAG_OVERRIDES: Partial<Record<FeatureFlag, AllowedFeatureFlagTypes>> = {
  // Re-enable HTTP Basic Auth autofill (webRequest.onAuthRequired).
  [FeatureFlag.EnableBasicAuthResponse]: true,
  // Keep the classic popup list/header, which the dense styles and row behavior target.
  [FeatureFlag.VFO1Foundation]: false,
  // Keep "click row = view item" semantics instead of "click suggestion = autofill".
  [FeatureFlag.PM31039ItemActionInExtension]: false,
};
