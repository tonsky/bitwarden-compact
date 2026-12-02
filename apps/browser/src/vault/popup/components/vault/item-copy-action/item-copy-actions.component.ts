import { AsyncPipe } from "@angular/common";
import { Component, input, inject } from "@angular/core";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { CipherType } from "@bitwarden/common/vault/enums";
import {
  CipherViewLike,
  CipherViewLikeUtils,
} from "@bitwarden/common/vault/utils/cipher-view-like-utils";
import { IconButtonModule, ItemModule } from "@bitwarden/components";
import {
  CopyCipherFieldDirective,
  VaultCopyButtonsService,
  VaultItemCopyActionsComponent,
} from "@bitwarden/vault";

// FIXME(https://bitwarden.atlassian.net/browse/CL-764): Migrate to OnPush
// eslint-disable-next-line @angular-eslint/prefer-on-push-component-change-detection
@Component({
  selector: "app-item-copy-actions",
  templateUrl: "item-copy-actions.component.html",
  imports: [
    VaultItemCopyActionsComponent,
    AsyncPipe,
    JslibModule,
    ItemModule,
    IconButtonModule,
    CopyCipherFieldDirective,
  ],
})
export class ItemCopyActionsComponent {
  protected showQuickCopyActions$ = inject(VaultCopyButtonsService).showQuickCopyActions$;
  protected readonly CipherType = CipherType;
  protected readonly CipherViewLikeUtils = CipherViewLikeUtils;

  readonly cipher = input.required<CipherViewLike>();
}
