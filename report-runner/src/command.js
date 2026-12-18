// Command bar entry points for Afterglow Report Runner.
// Loaded by the ribbon as a classic script (not a module), so it keeps to one global:
// window.Afterglow.ReportRunner.
/* global Xrm */
(function (root) {
  "use strict";

  var PANE_RESOURCE = "afg_/reportrunner/pane.html";
  var PANE_ID = "afg_reportrunner";
  var STORAGE_PREFIX = "afg.reportrunner.";
  var VISIBILITY = { form: 2, grid: 3 };
  var MAX_IDS = 250;
  var availability = {};

  function cleanId(id) {
    return String(id || "").replace(/[{}]/g, "").toLowerCase();
  }

  // Same query as lib/fetchxml.js reportListFetch, with top=1: is there any report to show?
  function anyReportFetch(objectTypeCode, visibility, languageId) {
    return (
      '<fetch top="1"><entity name="report"><attribute name="reportid"/>' +
      '<filter type="and"><condition attribute="reporttypecode" operator="eq" value="1"/>' +
      '<condition attribute="languagecode" operator="in"><value>-1</value><value>' + Number(languageId) + "</value></condition></filter>" +
      '<link-entity name="reportvisibility" from="reportid" to="reportid" link-type="inner">' +
      '<filter><condition attribute="visibilitycode" operator="eq" value="' + Number(visibility) + '"/></filter></link-entity>' +
      '<link-entity name="reportentity" from="reportid" to="reportid" link-type="inner">' +
      '<filter><condition attribute="objecttypecode" operator="eq" value="' + Number(objectTypeCode) + '"/></filter></link-entity>' +
      "</entity></fetch>"
    );
  }

  /**
   * Enable rule: true when the table has at least one report for this place
   * (2 = forms, 3 = grids). Cached per table and place for the page's lifetime.
   * On any error it answers true, so the pane can show the real message.
   */
  function hasReports(entityName, visibility) {
    if (!entityName) return Promise.resolve(false);
    var key = entityName + ":" + visibility;
    if (!availability[key]) {
      var languageId = Xrm.Utility.getGlobalContext().userSettings.languageId;
      availability[key] = Xrm.Utility.getEntityMetadata(entityName, [])
        .then(function (meta) {
          var fetch = anyReportFetch(meta.ObjectTypeCode, visibility, languageId);
          return Xrm.WebApi.retrieveMultipleRecords("report", "?fetchXml=" + encodeURIComponent(fetch));
        })
        .then(function (result) {
          return result.entities.length > 0;
        })
        .catch(function () {
          return true;
        });
    }
    return availability[key];
  }

  function openPane(context) {
    var data = JSON.stringify(Object.assign({ v: 1, mode: "pane" }, context));
    var page = { pageType: "webresource", webresourceName: PANE_RESOURCE, data: data };
    var panes = Xrm.App && Xrm.App.sidePanes;
    if (!panes) {
      return Xrm.Navigation.navigateTo(page, {
        target: 2,
        position: 2,
        width: { value: 480, unit: "px" },
        title: "Run report",
      });
    }
    var existing = panes.getPane(PANE_ID);
    if (existing) existing.close();
    return panes
      .createPane({ title: "Run report", paneId: PANE_ID, canClose: true, width: 480, isSelected: true })
      .then(function (pane) {
        return pane.navigate(page);
      });
  }

  function stash(fetchXml) {
    if (!fetchXml) return undefined;
    try {
      var key = STORAGE_PREFIX + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      // Keep only the latest few view queries.
      for (var i = window.sessionStorage.length - 1; i >= 0; i--) {
        var k = window.sessionStorage.key(i);
        if (k && k.indexOf(STORAGE_PREFIX) === 0) window.sessionStorage.removeItem(k);
      }
      window.sessionStorage.setItem(key, fetchXml);
      return key;
    } catch (e) {
      return undefined;
    }
  }

  /** Form command: run a report on the open record. */
  function runFromForm(formContext) {
    var entity = formContext.data.entity;
    var id = cleanId(entity.getId());
    if (!id) {
      return Xrm.Navigation.openAlertDialog({ text: "Save the record before running a report on it." });
    }
    return openPane({ table: entity.getEntityName(), source: "form", ids: [id] });
  }

  /** Grid and subgrid command: run a report on the selected rows, or on the view. */
  function runFromGrid(selectedControl, selectedIds, entityName, source) {
    var ids = (selectedIds || []).map(cleanId);
    if (ids.length > MAX_IDS) {
      return Xrm.Navigation.openAlertDialog({
        text: "Select " + MAX_IDS + " rows or fewer, or clear the selection to run the report on the whole view.",
      });
    }
    var viewFetch = null;
    try {
      if (selectedControl && typeof selectedControl.getFetchXml === "function") viewFetch = selectedControl.getFetchXml();
    } catch (e) {
      viewFetch = null;
    }
    return openPane({ table: entityName, source: source === "subgrid" ? "subgrid" : "grid", ids: ids, viewKey: stash(viewFetch) });
  }

  root.Afterglow = root.Afterglow || {};
  root.Afterglow.ReportRunner = {
    hasReports: hasReports,
    runFromForm: runFromForm,
    runFromGrid: runFromGrid,
    VISIBILITY: VISIBILITY,
  };
})(typeof window !== "undefined" ? window : this);
