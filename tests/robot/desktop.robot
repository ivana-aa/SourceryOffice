*** Settings ***
Library    OperatingSystem
Library    Process
Test Timeout    3 minutes

*** Variables ***
${ROOT}    ${CURDIR}/../..

*** Test Cases ***
Open Edit Undo Redo Save And Reopen DOCX
    Run Desktop Scenario    docx

Switch And Close Tabs And Find Replace In A Dockable Panel
    Run Desktop Scenario    tabs-find

Export Current Unsaved Pages To A Valid PDF
    Run Desktop Scenario    pdf
    ${python}=    Evaluate    sys.executable    modules=sys
    ${checks}=    Run Process    ${python}    ${CURDIR}/verify-pdf.py    ${OUTPUT DIR}/pdf/current-unsaved.pdf
    Should Be Equal As Integers    ${checks.rc}    0    ${checks.stdout}${\n}${checks.stderr}
    Log    ${checks.stdout}

Light And Dark Workbench Controls And Narrow Layout
    Run Desktop Scenario    themes

Native Floating Chat Loops Through The Local Provider And Returns To Dock
    Run Desktop Scenario    floating-ai

*** Keywords ***
Run Desktop Scenario
    [Arguments]    ${name}
    Create Directory    ${OUTPUT DIR}/${name}
    ${result}=    Run Process    node    ${CURDIR}/desktop.cjs    ${name}    ${OUTPUT DIR}
    ...    cwd=${ROOT}    timeout=150s    on_timeout=kill    output_encoding=UTF-8
    ...    stdout=${OUTPUT DIR}/${name}/stdout.txt    stderr=${OUTPUT DIR}/${name}/stderr.txt
    Should Be Equal As Integers    ${result.rc}    0    ${result.stdout}${\n}${result.stderr}
    Log    ${result.stdout}
