import { clsx } from "clsx";
import { type FunctionalComponent, type HTMLAttributes, type JSX, createElement } from "preact";

export type TextProps<Tag extends keyof JSX.IntrinsicElements = "span"> = (
  | {
      type?: "paragraph";
      size?: "s" | "m" | "l";
    }
  | {
      type: "ui";
      size: "s" | "m" | "l" | "xs";
    }
) & {
  /**
   * Additional class name
   */
  className?: string;
  bold?: boolean;
  tag?: Tag;
} & Omit<JSX.IntrinsicElements[Tag], "type" | "size" | "className" | "bold" | "tag">;

export const Text = <Tag extends keyof JSX.IntrinsicElements = "span">({
  size = "m",
  tag = "span" as Tag,
  type = "paragraph",
  bold = false,
  className,
  children,
  ...rest
}: TextProps<Tag>) => {
  if (type === "paragraph") {
    return createElement<{ className: string }>(
      tag,
      { ...rest, className: clsx(`paragraphs-text-${size}${bold ? "-bold" : ""}`, className) },
      children,
    );
  }

  if (type === "ui") {
    return createElement<{ className: string }>(
      tag,
      { ...rest, className: clsx(`ui-text-${size}-ui${bold ? "-bold" : ""}`, className) },
      children,
    );
  }

  return null;
};

export type CodeProps = {
  type?: "paragraph" | "ui";
  size?: "s" | "m";
  /**
   * Additional class name
   */
  className?: string;
  bold?: boolean;
  tag?: keyof JSX.IntrinsicElements;
};

export const Code: FunctionalComponent<CodeProps> = ({
  size = "m",
  tag = "span",
  type = "paragraph",
  bold = false,
  className,
  children,
  ...rest
}) => {
  if (type === "paragraph") {
    return createElement(
      tag,
      { ...rest, className: clsx(`paragraphs-code-${size}${bold ? "-bold" : ""}`, className) },
      children,
    );
  }

  if (type === "ui") {
    return createElement(
      tag,
      { ...rest, className: clsx(`ui-code-${size}-ui${bold ? "-bold" : ""}`, className) },
      children,
    );
  }

  return null;
};

export type HeadingProps = {
  size?: "s" | "m" | "l";
  /**
   * Additional class name
   */
  className?: string;
  tag?: keyof JSX.IntrinsicElements;
} & Omit<HTMLAttributes, "size" | "className" | "tag">;

export const Heading: FunctionalComponent<HeadingProps> = ({
  size = "m",
  tag = "span",
  className,
  children,
  ...rest
}) => {
  return createElement(tag, { ...rest, className: clsx(`headings-head-${size}`, className) }, children);
};
