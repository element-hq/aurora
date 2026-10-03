import { useViewModel } from "@element-hq/web-shared-components";
import type React from "react";
import { useState } from "react";
import type { TimelineViewModel } from "./TimelineViewModel";

export interface ComposerProps {
    timelineViewModel: TimelineViewModel;
}

export const Composer: React.FC<ComposerProps> = ({ timelineViewModel }) => {
    const [composer, setComposer] = useState("");
    const { typing, readBy } = useViewModel(timelineViewModel);

    return (
        <div className="mx_Composer">
            <div className="mx_TimelineStatus" data-testid="timeline-status">
                {typing.length > 0 && `${typing.join(", ")} typing… `}
                {readBy.length > 0 && `Read by ${readBy.join(", ")}`}
            </div>
            <div className="mx_Composer_wrapper">
                <textarea
                    id="mx_Composer_textarea"
                    placeholder="Send a message"
                    rows={1}
                    value={composer}
                    onChange={(e) => {
                        setComposer(e.currentTarget.value);
                        timelineViewModel.typing(e.currentTarget.value !== "");
                    }}
                    onKeyDown={(e) => {
                        if (e.key === "Enter" && composer) {
                            timelineViewModel.typing(false);
                            timelineViewModel.sendMessage(composer);
                            setComposer("");
                            e.preventDefault();
                        }
                    }}
                />
                {/* <button
                    id="mx_Composer_send"
                    onClick={() => {
                        if (composer) {
                            timelineViewModel.sendMessage(composer);
                            setComposer("");
                        }
                    }}
                >
                    Send
                </button> */}
            </div>
        </div>
    );
};
