/*
 *
 *  * Copyright 2025 New Vector Ltd.
 *  *
 *  * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 *  * Please see LICENSE files in the repository root for full details.
 *
 */

import type { UserStatus } from "@element-hq/web-shared-components";
import type {
    ClientInterface,
    LatestEventValue,
    RoomInfo,
    RoomInterface,
    TimelineItemContent as TimelineItemContentType,
} from "../generated/matrix_sdk_ffi.ts";
import {
    LatestEventValue as LatestEventValueEnum,
    Membership,
    MsgLikeKind,
    RoomNotificationMode,
    TimelineItemContent,
} from "../generated/matrix_sdk_ffi.ts";
import { mxcToUrl } from "../utils/mxcToUrl";
import { userStatusFromProfile } from "../utils/userStatus";

export interface NotificationState {
    isMention: boolean;
    isNotification: boolean;
    isActivityNotification: boolean;
    hasAnyNotificationOrActivity: boolean;
    invited: boolean;
}

/**
 * A summary of a room.
 * Contains all the data needed to display a room in the room list.
 */
export interface RoomSummary {
    /** The SDK room object */
    room: RoomInterface;

    /** Room ID */
    id: string;

    /** Display name */
    name: string;

    /** Avatar URL (already converted to http URL) */
    avatar?: string;

    /** Message preview text */
    messagePreview?: string;

    /** Whether to show notification decoration */
    showNotificationDecoration: boolean;

    /** Notification state details */
    notificationState: NotificationState;

    /** Whether there's an active call */
    hasParticipantInCall: boolean;

    /** Whether the room name should be bold */
    isBold: boolean;

    /** Number of unread messages */
    unreadMessagesCount: number;

    /** Number of unread mentions */
    unreadMentionsCount: number;

    /** Number of unread notifications */
    unreadNotificationsCount: number;

    /** Room membership status */
    membership?: Membership;

    /** Whether room is a direct message */
    isDirect: boolean;

    /** Whether the SDK considers the room a DM (matches the People room list filter) */
    isDm: boolean;

    /** Whether room is marked as favourite */
    isFavourite: boolean;

    /** Whether room is marked as low priority */
    isLowPriority: boolean;

    /** Whether room is explicitly marked as unread */
    isMarkedUnread: boolean;

    /** The MSC4426 status of the other user, if this is a DM */
    userStatus?: UserStatus;
}

/**
 * Build a RoomSummary from room info and latest event.
 */
/**
 * Extract the message content from a {@link LatestEventValue}, if it carries
 * one. The `Remote` and `Local` variants carry a `TimelineItemContent`; `None`
 * and `RemoteInvite` do not.
 */
function latestEventContent(
    latestEvent?: LatestEventValue,
): TimelineItemContentType | undefined {
    if (!latestEvent) return undefined;
    if (
        LatestEventValueEnum.Remote.instanceOf(latestEvent) ||
        LatestEventValueEnum.Local.instanceOf(latestEvent)
    ) {
        return latestEvent.inner.content;
    }
    return undefined;
}

export function buildRoomSummary(
    client: ClientInterface,
    room: RoomInterface,
    roomInfo: RoomInfo,
    latestEvent?: LatestEventValue,
): RoomSummary {
    // numUnreadNotifications = messages that will notify based on user's notification settings
    // numUnreadMentions = messages with mentions/highlights for the user
    // numUnreadMessages = all "interesting" messages (independent of notification settings)
    const hasNotifications = Number(roomInfo.numUnreadNotifications) > 0;
    const hasMentions = Number(roomInfo.numUnreadMentions) > 0;
    const hasUnreadMessages = Number(roomInfo.numUnreadMessages) > 0;
    const invited = roomInfo.membership === Membership.Invited;
    const isMarkedUnread = roomInfo.isMarkedUnread;

    const notificationState: NotificationState = {
        isMention: hasMentions,
        isNotification: hasNotifications || isMarkedUnread,
        // Activity notification = has unread messages but no notification-level unreads
        // OR the room is explicitly marked as unread (and has no notifications)
        isActivityNotification: hasUnreadMessages && !hasNotifications,
        hasAnyNotificationOrActivity:
            hasUnreadMessages || hasNotifications || invited || isMarkedUnread,
        invited,
    };

    // Use room ID as fallback if displayName is missing, matching iOS behavior
    const displayName = roomInfo.displayName?.trim() || roomInfo.id;
    const avatarUrl = roomInfo.avatarUrl;

    const latestContent =
        latestEvent !== undefined
            ? latestEventContent(latestEvent)
            : undefined;
    const messagePreview =
        latestContent &&
        TimelineItemContent.MsgLike.instanceOf(latestContent) &&
        MsgLikeKind.Message.instanceOf(latestContent.inner.content.kind)
            ? latestContent.inner.content.kind.inner.content.body
            : undefined;

    // In a DM the only hero is the other user, and the SDK updates heroes'
    // profiles (including status) as they change.
    const dmUser =
        roomInfo.isDm && roomInfo.heroes.length === 1
            ? roomInfo.heroes[0]
            : undefined;
    const userStatus = dmUser
        ? userStatusFromProfile(dmUser.status, dmUser.call)
        : undefined;

    return {
        room,
        id: roomInfo.id,
        name: displayName,
        avatar: avatarUrl ? mxcToUrl(client, avatarUrl) : undefined,
        messagePreview,
        showNotificationDecoration:
            notificationState.hasAnyNotificationOrActivity,
        notificationState,
        hasParticipantInCall: Boolean(roomInfo.hasRoomCall),
        isBold: notificationState.hasAnyNotificationOrActivity,
        unreadMessagesCount: Number(roomInfo.numUnreadMessages),
        unreadMentionsCount: Number(roomInfo.numUnreadMentions),
        unreadNotificationsCount: Number(roomInfo.numUnreadNotifications),
        membership: roomInfo.membership,
        isDirect: roomInfo.isDirect,
        isDm: roomInfo.isDm,
        isFavourite: roomInfo.isFavourite,
        isLowPriority: roomInfo.isLowPriority,
        isMarkedUnread,
        userStatus,
    };
}
