/**
 * The desktop's cut on a task's title: its create_task and update_task
 * handlers store the title sliced to 200 characters. New task looks for a
 * long title on the board the way the desktop stored it, and Edit task sends
 * one already cut.
 */
export const DESKTOP_TASK_TITLE_MAX_LENGTH = 200;
