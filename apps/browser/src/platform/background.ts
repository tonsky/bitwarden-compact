import { ConsoleLogService } from "@bitwarden/common/platform/services/console-log.service";

import { registerDenseUiMessages } from "../background/dense-ui.background";
import MainBackground from "../background/main.background";

const logService = new ConsoleLogService(false);
const bitwardenMain = ((self as any).bitwardenMain = new MainBackground());
registerDenseUiMessages(bitwardenMain); // bitwarden-dense fork: custom popup API
bitwardenMain.bootstrap().catch((error) => logService.error(error));
