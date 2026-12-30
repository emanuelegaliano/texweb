// The table of contents of a page is a flat list of sections and subsections, in reading order.

// index of the section that contains entry i (itself, when it is a section); -1 before the first one
export const sectionOf = (levels, i) => levels.slice(0, i + 1).lastIndexOf('section');
