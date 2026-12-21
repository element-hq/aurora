/*
 *
 *  * Copyright 2025 New Vector Ltd.
 *  *
 *  * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 *  * Please see LICENSE files in the repository root for full details.
 *
 */

import { BaseViewModel } from "@element-hq/web-shared-components";
import { Membership, type RoomInfo } from "../index.web";
import { MemberListViewModel } from "../MemberList/MemberListViewModel";
import { buildRoomSummary, type RoomSummary } from "../RoomList/RoomSummary";
import { TimelineViewModel } from "../Timeline/TimelineViewModel";
import { printRustError } from "../utils/printRustError";
import type { Props, RoomViewSnapshot } from "./room-view.types";

export class RoomViewModel extends BaseViewModel<RoomViewSnapshot, Props> {
    public constructor(props: Props) {
        const roomId = props.room.id();
        const timelineViewModel = new TimelineViewModel({ room: props.room });
        const memberListViewModel = new MemberListViewModel({
            room: props.room,
        });

        super(props, {
            timelineViewModel,
            memberListViewModel,
            roomHeaderViewModel: undefined, // Will be set asynchronously
            roomId,
            invited: props.room.membership() === Membership.Invited,
            client: props.client,
        });

        this.disposables.track(timelineViewModel);
        this.disposables.track(memberListViewModel);

        // Load room summary for header and subscribe to updates
        this.loadRoomHeader();
        this.subscribeToRoomInfoUpdates();
    }

    private async loadRoomHeader(): Promise<void> {
        const [roomInfo, latestEvent] = await Promise.all([
            this.props.room.roomInfo(),
            this.props.room.latestEvent(),
        ]);

        const roomHeaderViewModel = buildRoomSummary(
            this.props.client,
            this.props.room,
            roomInfo,
            latestEvent,
        );

        this.snapshot.merge({ roomHeaderViewModel, ...invited(roomInfo) });
    }

    join = async (): Promise<void> => {
        // A photon invite's Welcome may still be in flight: retry a join
        // the group refuses for a while.
        for (let i = 0; ; i++) {
            try {
                await this.props.room.join();
                return;
            } catch (e) {
                if (i < 30 && /group yet/.test(`${e} ${JSON.stringify(e)}`)) {
                    await new Promise((r) => setTimeout(r, 1000));
                    continue;
                }
                printRustError("joining failed", e);
                return;
            }
        }
    };

    private subscribeToRoomInfoUpdates(): void {
        // Subscribe to room info updates to keep header reactive
        const roomInfoObservationToken =
            this.props.room.subscribeToRoomInfoUpdates({
                call: async (roomInfo) => {
                    // When room info changes, rebuild the summary
                    const latestEvent = await this.props.room.latestEvent();
                    const roomHeaderViewModel = buildRoomSummary(
                        this.props.client,
                        this.props.room,
                        roomInfo,
                        latestEvent,
                    );
                    this.snapshot.merge({
                        roomHeaderViewModel,
                        ...invited(roomInfo),
                    });
                },
            });

        this.disposables.track(() => {
            roomInfoObservationToken.cancel();
        });
    }
}

function invited(roomInfo: RoomInfo): { invited: boolean } {
    return { invited: roomInfo.membership === Membership.Invited };
}
