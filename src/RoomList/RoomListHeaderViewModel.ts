/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import {
    BaseViewModel,
    type RoomListHeaderViewModel as RoomListHeaderViewModelInterface,
    type RoomListHeaderViewSnapshot,
} from "@element-hq/web-shared-components";
import type { ClientViewModel } from "../ClientViewModel";

export class RoomListHeaderViewModel
    extends BaseViewModel<RoomListHeaderViewSnapshot, null>
    implements RoomListHeaderViewModelInterface
{
    constructor(private readonly clientViewModel: ClientViewModel) {
        super(null, {
            title: "Chats",
            displayComposeMenu: true,
            displaySpaceMenu: false,
            canCreateRoom: true,
            canCreateVideoRoom: true,
            canInviteInSpace: true,
            canAccessSpaceSettings: false,
            activeSortOption: "recent",
            isMessagePreviewEnabled: false,
        });
    }

    // Arrow functions: the shared header view calls these detached.
    createChatRoom = (): void => {
        void this.clientViewModel.createPhotonRoom();
    };

    createRoom = (): void => {
        void this.clientViewModel.createPhotonRoom();
    };

    createVideoRoom(): void {
        // TODO: Implement create video room logic here
    }

    openSpaceHome(): void {
        // TODO: Implement open space home logic here
    }

    inviteInSpace(): void {
        // TODO: Implement invite in space logic here
    }

    openSpacePreferences(): void {
        // TODO: Implement open space preferences logic here
    }

    openSpaceSettings(): void {
        // TODO: Implement open space settings logic here
    }

    sort(): void {
        // TODO: Implement sort logic here
    }

    toggleMessagePreview(): void {
        // TODO: Implement toggle message preview logic here
    }
}
