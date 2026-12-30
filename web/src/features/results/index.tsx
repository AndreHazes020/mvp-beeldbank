// Stand-ins from the foundation task: the results feature (Task B6) replaces this file.
// App draws both inside the sheet (a panel on a desktop), and only once a place is chosen:
//
//   ResultsHead   stays in view at the top: the count line and the filter chips
//   Results       (the default export) the list of cards below it, which scrolls
//
// Keep both names.
export function ResultsHead() {
  return (
    <div className="slot-name" data-feature="results-head">
      results head
    </div>
  );
}

export default function Results() {
  return (
    <div className="slot-name" data-feature="results">
      results
    </div>
  );
}
