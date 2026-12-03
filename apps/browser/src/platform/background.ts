import { ConsoleLogService } from "@bitwarden/common/platform/services/console-log.service";

import { registerCompactUiMessages } from "../background/compact-ui.background";
import MainBackground from "../background/main.background";

const logService = new ConsoleLogService(false);
const bitwardenMain = ((self as any).bitwardenMain = new MainBackground());
registerCompactUiMessages(bitwardenMain); // bitwarden-compact fork: custom popup API
bitwardenMain.bootstrap().catch((error) => logService.error(error));
