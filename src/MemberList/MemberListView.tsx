import { Form, TooltipProvider } from "@vector-im/compound-web";
import type React from "react";
import { Flex, useViewModel } from "@element-hq/web-shared-components";
import type { JSX } from "react";
import { Virtuoso } from "react-virtuoso";

import BaseCard from "./BaseCard";
import { MemberListHeaderView } from "./MemberListHeaderView";
import { type MemberWithSeparator, SEPARATOR } from "./member-list-view.types";
import type { MemberListViewModel } from "./MemberListViewModel";
import { RoomMemberTileView } from "./tiles/RoomMemberTileView";
import type { ClientInterface } from "../generated/matrix_sdk_ffi";
import "./MemberList.css";

interface IProps {
    vm: MemberListViewModel;
    client: ClientInterface;
}

const MemberListView: React.FC<IProps> = (props: IProps) => {
    const { vm, client } = props;

    const { members } = useViewModel(vm);

    const getRowComponent = (item: MemberWithSeparator): JSX.Element => {
        if (item === SEPARATOR) {
            return <hr className="mx_MemberListView_separator" />;
            // } else if (item.member) {
        }
        return (
            <RoomMemberTileView
                member={item}
                client={client}
                showPresence={false}
            />
        );
        // }
        // } else {
        // 	return <ThreePidInviteTileView threePidInvite={item.threePidInvite} />;
        // }
    };

    const getRowHeight = ({ index }: { index: number }): number => {
        if (members[index] === SEPARATOR) {
            /**
             * This is a separator of 2px height rendered between
             * joined and invited members.
             */
            return 2;
        }
        /**
         * The actual member tiles have a height of 56px.
         */
        return 56;
    };

    const rowRenderer = ({
        index,
        data,
    }: {
        index: number;
        data: MemberWithSeparator;
    }): JSX.Element => {
        return (
            <div
                key={
                    data === SEPARATOR
                        ? "separator"
                        : `key_${index}_${data.displayName ?? "separator"}`
                }
                style={{ height: getRowHeight({ index }) }}
            >
                {getRowComponent(data)}
            </div>
        );
    };

    return (
        <TooltipProvider>
            <BaseCard
                id="memberlist-panel"
                className="mx_MemberListView"
                ariaLabelledBy="memberlist-panel-tab"
                role="tabpanel"
                header={"People"}
                onClose={() => {}}
            >
                <Flex
                    align="stretch"
                    direction="column"
                    className="mx_MemberListView_container"
                >
                    <Form.Root>
                        <MemberListHeaderView vm={vm} />
                    </Form.Root>
                    {/* The rows are the members plus the separator, so the
                        count comes from the data; a fixed total count hid
                        the last row. */}
                    <Virtuoso
                        data={members}
                        components={{ Footer: () => <div style={{ height: 32 }} /> }}
                        itemContent={(index, data) =>
                            rowRenderer({ index, data })
                        }
                    />
                </Flex>
            </BaseCard>
        </TooltipProvider>
    );
};

export default MemberListView;
