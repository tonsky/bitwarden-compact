// bitwarden-compact fork: feature flags pinned locally, regardless of what the server says.
import { AllowedFeatureFlagTypes, FeatureFlag } from "../../../enums/feature-flag.enum";

export const COMPACT_FLAG_OVERRIDES: Partial<Record<FeatureFlag, AllowedFeatureFlagTypes>> = {
  // Re-enable HTTP Basic Auth autofill (webRequest.onAuthRequired).
  [FeatureFlag.EnableBasicAuthResponse]: true,
};
